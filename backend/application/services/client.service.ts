import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";
import { readBackfilledScalarHousehold } from "application/policies/baby-record-provenance.policy";
import type { ClientEndDateChangeDecision, ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import type { StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import { BadRequestException, ConflictException, Injectable, Inject, InternalServerErrorException, Logger, NotFoundException, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { isUUID } from "class-validator";
import { assertAuthorityPointerWrite, AuthorityConflictError, discoverAuthorityClientIds } from "infrastructure/database/utils/eformsign-contract-authority";
import { randomUUID } from "node:crypto";
import {
    eformsignCustomerPhone,
    extractEformsignContractEndDate,
    extractEformsignContractClientCandidate,
    toEformsignDocumentDetail,
} from "application/utils/eformsign-contract-client-candidate";
import { compareEformsignClientIdentity } from "application/utils/eformsign-client-identity";
import {
    CONTRACT_SEND_BUSINESS_DAYS_THRESHOLD,
    findLatestContractSignalsByClientId,
    isActiveContractSignal,
    isVoidedContractSignal,
    isContractSendRequired,
    type LatestContractSignal,
} from "application/utils/current-contract-document";
import { resolveEformsignDocDisplayStatus } from "application/utils/eformsign-doc-display-status";
import { findMissingServiceRecordAlertsWithProgress } from "application/policies/missing-service-record-alert.policy";
import { EformsignDocumentSnapshotService } from "application/services/eformsign-document-snapshot.service";
import { ClientNoteService } from "application/services/client-note.service";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import {
    readContractInfoInTransaction,
    recordContractInfoChangeInTransaction,
    type ContractInfoSnapshot,
} from "application/services/client-contract-info-change";
import { readClientCaseSessionCounts, reconcileClientSessionCut } from "application/services/client-session-cut";
import {
    configuredServiceRecordTemplateIds,
    isServiceRecordEformsignDocument,
} from "application/utils/eformsign-document-kind";
import { extractPhoneCandidates, normalizePhone } from "application/utils/normalize-phone";
import {
    CreateClientUsecase,
    DeleteClientUsecase,
    FindClientByIdUsecase,
    ListClientsUsecase,
    ListClientsPaginatedUsecase,
    UpdateClientUsecase,
} from "application/usecases/client";
import { LinkMirroredEformsignDocByPhoneUsecase } from "application/usecases/eformsign-doc";
import {
    assertAllowedClientArea,
    assertAllowedServiceStatus,
    assertClientDurationMatchesDates,
    assertClientPhoneInput,
    clientCodeOnlyProblemBody,
    clientProblemBody,
    deriveClientDuration,
    findClientByNormalizedPhone,
    mergeAndValidateClientServicePeriod,
    parseClientDate,
    PRE_BOOKING_REPLACEMENT_REFUSAL_DETAIL,
    resolveSavedServiceStatus,
} from "application/usecases/client/client-write-validation";
import { requestedClientDurationChange } from "application/usecases/client/client-write-normalization";
import {
    assertEmployeeAssignmentShape,
    assertStaffEligibility,
    type EmployeeAssignmentCandidate,
} from "application/policies/employee-assignment-eligibility.policy";
import { codeOnlyProblemBody, codeOnlyProblemException, problemBody, uncertainProblemBody } from "application/utils/problem-bodies";
import {
    assertCorrectedSchedulePeriodsDoNotOverlap,
    assertNoActiveEmployeeScheduleOverlap,
    CLIENT_LIVE_SCHEDULE_ORDER,
    clientLiveScheduleWhere,
    employeeScheduleHandoverPeriod,
    employeeScheduleReplacementEndDate,
    lockEmployeesForScheduleWrite,
} from "application/policies/employee-schedule-invariants.policy";
import {
    lockServiceRecordWriteSet,
} from "application/policies/service-record-write-lock.policy";
import {
    ClientEntity,
    clientDurationOutOfRangeMessage,
    CLIENT_DURATION_NEEDS_SERVICE_PERIOD_MESSAGE,
    mergeServiceDayPolicy,
    serviceDayPolicyOf,
} from "domain/entities/client.entity";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import {
    CLIENT_REPOSITORY,
    ClientListSummary,
    ClientListTab,
    clientListTabWhere,
    getClientListDateRanges,
    getEffectiveClientServiceStatus,
    IClientRepository,
} from "domain/repositories/client.repository.interface";
import { EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";
import { normalizeClientPricing } from "domain/services/client-pricing";
import { changedSessionCutFields } from "domain/services/client-session-cut";
import { isoDateInKorea, type KrBusinessDayCalendar } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import {
    DASHBOARD_DUE_WINDOW_BUSINESS_DAYS,
    selectDashboardDueClients,
    type DashboardDueInfo,
} from "domain/utils/dashboard-due-window";
import { PrismaService } from "infrastructure/database/prisma.service";
import { loadClientRecordCompletion, loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import {
    isAutomaticServiceStatusTransitionAllowed,
    resolveClientServiceState,
    SERVICE_STATUS,
    type ClientRecordCompletion,
    ServiceStatusType,
} from "domain/value-objects/service-status.vo";
import {
    resolveReviewStageStatusCode,
    reviewerTempSaveStorageFilter,
} from "domain/utils/eformsign-status-code";
import { isRevokeRequestedStatus } from "domain/constants/eformsign-doc-status.constants";
import {
    EFORMSIGN_AUTO_LINK_ELIGIBLE_STATUS_CODES,
    isEformsignAutoLinkEligibleStatus,
} from "domain/constants/eformsign-auto-link-status";
import {
    COMPLETED_DOCUMENT_STATUS_TYPES,
    CREATED_DOCUMENT_STATUS_TYPES,
    hasCustomerSigned,
    OPENED_DOCUMENT_STATUS_TYPES,
    REQUESTED_DOCUMENT_STATUS_TYPES,
} from "domain/utils/eformsign-customer-signature";
import { MessageTriggerService } from "./message-trigger.service";
import { MessageAutomationIntentService } from "./message-automation-intent.service";
import { ServiceRecordLinkService } from "./service-record-link.service";
import {
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "./service-record-lifecycle.service";
import {
    hasAuthoritativeServiceRecordCount,
    isOutOfPeriodDay,
    offsetServiceRecordDate,
    servicePeriodSessionCount,
} from "./service-record-period-mismatch.service";
import { ServiceRecordStartDateChangeService } from "./service-record-start-date-change.service";
import { isEndDateOnlyChange, ServiceRecordEndDateChangeService } from "./service-record-end-date-change.service";
import { SystemSettingService } from "./system-setting.service";
import { permitsRecordLinkRecovery, recordLinkClientStatus, type RecordLinkStatusInputs } from "infrastructure/database/repositories/record-link-recovery.repository";
import { MessageAutomationBranchLockService } from "./message-automation-branch-lock.service";
import {
    manualScheduleConflict,
    persistReevaluationIntents,
    writeClientSchedulePeriod,
} from "./service-record-schedule-realignment.service";
import { AgentAutomationRecordStoreService } from "../agent/agent-automation-record-store.service";
import { CLIENT_AUTOMATION_IMPACT, type ClientAutomationImpactPort } from "domain/ports/client-automation-impact.port";
import type { AgentAutomationEffect } from "domain/entities/agent-automation-consent";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { AdminAuditEventWriter } from "./admin-audit-event.service";
import type { ServiceRecordAdminActor } from "./admin-service-record.service";
import {
    allocationConflict,
    allocationProjection,
    assertAllocationStaffInput,
    closeScheduleAllocation,
    hasAllocationInput,
    loadClientAllocations,
    persistClientAllocation,
    planClientAllocation,
    planLegacyClientAllocation,
    sameProviders,
    type AuditedLegacyRecordBinding,
    type ClientAllocationInput,
    type ClientAllocationProjection,
} from "./client-allocation.service";
import { legacyRecordBindingConflict, proveLegacyRecordBinding, type LegacyRecordBinding } from "./client-legacy-record-binding";
import { getKstCalendarDate } from "application/services/message-trigger-recipes";
import { buildTerminationSnapshot, nextTerminationMidnight } from "application/policies/client-termination-snapshot.policy";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { ClientTargetVersionMismatchError } from "application/usecases/client/update-client.usecase";
import {
    appendTerminationRequestedMarker,
    appendTerminationResolutionMarker,
    isTerminationPending,
    readLatestTerminationState,
    readTerminationSnapshotSource,
    readTerminationWindowSource,
    type TerminationRequestedMarker,
    type TerminationScope,
    type TerminationWindow,
} from "infrastructure/database/utils/client-termination-latch";
import { cancelTerminatedClientAutomaticJobsInTransaction } from "./client-termination-message-cancel";
import { resolveServiceRecordCaseTarget } from "./service-record-case-target";
import { hasConflictingUnboundCaseHistory } from "./service-record-token.service";

const FILTER_DAYS_THRESHOLD = 7;
// 071 (a reviewer rejection, 계약-04) is deliberately absent: the document is live — a later 070/072
// follows and the customer's signature is valid — so it reads "requested" like 070.
const REJECTED_DOCUMENT_STATUS_TYPES = new Set(["011", "021", "031", "061", "080"]);
// 040/045 (cancellation REQUESTED, not done) are deliberately absent: they are their own
// non-terminal "revoke_requested" status (see isRevokeRequestedStatus).
const REVOKED_DOCUMENT_STATUS_TYPES = new Set(["042", "090"]);
// Exported so repository/provider filters exclude the same stored deletion codes
// (the stored value is never the literal "deleted").
export const DELETED_DOCUMENT_STATUS_TYPES = new Set(["047", "049", "099"]);
const CONTRACT_AUTO_REGISTRATION_SOURCE = "contract_auto_registration";
const DEFAULT_SERVICE_PERIOD_MS = 365 * 24 * 60 * 60 * 1000;
/** The per-client Saturday / Sunday / holiday service-day flags. */
type ServiceDayFlagField = "allowSaturdayService" | "allowSundayService" | "allowHolidayService";
const PHONE_LOOKUP_SUFFIX_LENGTH = 4;
const PHONE_LINK_LOCK_RETRY_LIMIT = 3;
/** Returned by a phone-link attempt whose locked client set no longer matches the document owners. */
const PHONE_LINK_LOCK_SET_CHANGED = Symbol("PHONE_LINK_LOCK_SET_CHANGED");

// Document status type for eformsign documents
// Maps to eformsign_doc.statusType values:
// - 003/050: completed (완료)
// - 010: created (문서 생성됨)
// - 020: opened (서명 페이지 열림)
// - 060: requested (서명 요청됨/진행중)
// - 080: rejected (거부됨)
// - 060/041: requested (041 = a refused revoke; the document continues exactly like 060)
// - 040/045: revoke_requested (철회 요청됨 — cancellation requested, not done; eformsign may
//   still refuse it and the signer may continue, so it is non-terminal)
// - 042/090: revoked (철회됨)
// - 099: deleted (삭제됨)
export type DocumentStatusType = 'created' | 'opened' | 'completed' | 'requested' | 'revoke_requested' | 'rejected' | 'revoked' | 'deleted' | 'voided' | null;
// A document in one of these states is still "alive" — the client already has
// a contract in flight (or finished), so the "계약서 필요" signal must not fire
// even if it is unsigned. A pending cancellation (revoke_requested) is still a live
// contract until eformsign actually revokes it. Everything else (rejected/revoked/
// deleted/no document at all) is a dead document and falls back to the "발송 필요" check.
// `voided` (계약 파기) is dead too: it is deliberately absent from this set.
const ACTIVE_DOCUMENT_STATUSES = new Set<DocumentStatusType>(["created", "requested", "revoke_requested", "opened", "completed"]);
export type ClientBadgeKey =
    | "contract_info_mismatch"
    | "contract_required"
    | "contract_status"
    | "breast_pump"
    | "service_status"
    | "care_center";
export type ClientBadgeTone = "danger" | "success" | "primary" | "warning" | "neutral";
export type ClientBadgeStatus =
    | "active"
    | "preBooking"
    | "pending"
    | "review"
    | "terminated"
    | "expired"
    | "completed"
    | "recordIncomplete"
    | "signed"
    | "breastPump"
    | "careCenter";

export interface ClientBadge {
    key: ClientBadgeKey;
    status: ClientBadgeStatus;
    label: string;
    tone: ClientBadgeTone;
    priority: number;
}

// Response type that includes employee information
export interface ClientWithEmployees extends Partial<ClientAllocationProjection> {
    id: number;
    name: string;
    createdAt: Date | null;
    address: string | null;
    phone: string | null;
    type: string | null;
    duration: number | null;
    fullPrice: string | null;
    grant: string | null;
    actualPrice: string | null;
    originalDuration: number | null;
    originalFullPrice: string | null;
    originalGrant: string | null;
    originalActualPrice: string | null;
    readonly copaymentReceivedDate: string | null;
    startDate: Date | null;
    endDate: Date | null;
    careCenter: boolean | null;
    voucherClient: boolean;
    birthday: string | null;
    dueDate: Date | null;
    birthDate: Date | null;
    serviceStatus: string | null;
    bookingConfirmedAt: string | null;
    breastPump: boolean;
    allowSaturdayService: boolean;
    allowSundayService: boolean;
    allowHolidayService: boolean;
    eDocId: string | null;
    areaId: string | null;
    smsAutomationEnabled: boolean;
    hasSigned: boolean;
    documentStatus: DocumentStatusType;
    /** ID of the same latest contract used for documentStatus. */
    latestContractDocumentId?: string | null;
    badges: ClientBadge[];
    actionRequired: ClientActionRequired | null;
    /** 제공기록지 문서를 만드는 몇 초 동안이라 시작일·종료일·서비스 기간을 잠시 바꿀 수 없어요. */
    serviceRecordPeriodLocked?: boolean;
    /** 제공기록지가 확정 단계예요. 시작일을 옮기면 제출·서명된 회차도 새 시작일로 함께 옮겨요. */
    serviceRecordFinalized?: boolean;
    /** 제공기록지 전자문서가 기관 검토 중이거나 완료됐어요. 이름·시작일·종료일을 고쳐도 그 문서는 바뀌지 않아요. */
    serviceRecordCompleted?: boolean;
    /** 기간 밖에 제출됐고 아직 유지하지 않은 회차가 있는 편집 가능 기록지가 있어요. */
    servicePeriodMismatch: boolean;
    /** 종료일이 지났는데 제공기록지가 모두 제출되지 않았어요 (상태는 진행중으로 남아요). */
    serviceRecordOverdue: boolean;
    primaryEmployee: { id: number; name: string; phone: string | null } | null;
    secondaryEmployee: { id: number; name: string; phone: string | null } | null;
}

export interface PaginatedClientWithEmployees {
    data: ClientWithEmployees[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

export type ActionRequiredReason = "교체 요청" | "서명 필요" | "발송 필요";

export interface ClientActionRequired {
    reason: ActionRequiredReason;
    priority: 1 | 2 | 3;
}

export interface ClientActionRequiredAlert extends ClientActionRequired {
    id: number;
    name: string;
    createdAt: Date | null;
}

export interface DashboardOverview {
    stats: {
        activeClients: number;
        contractsNotSent: number;
        contractsPendingSignature: number;
        upcomingThisMonth: number;
        upcomingNextMonth: number;
    };
    clients: PaginatedClientWithEmployees;
}

export interface DashboardDue {
    asOf: string;
    windowBusinessDays: number;
    stats: DashboardOverview["stats"];
    counts: { starting: number; ending: number; total: number };
    data: Array<ClientWithEmployees & { due: DashboardDueInfo }>;
    total: number;
    page: number;
    limit: number;
    totalPages: number;
}

const TERMINATION_UPDATE_OPTION_FIELDS = new Set([
    "serviceStatus",
    "confirmTermination",
    "actorUserId",
    "requireEndDateDecision",
    "expectedEndDate",
    "expectedServiceDays",
    "expectedAllocationVersion",
    "endDateChange",
    "allowBusinessDayMismatch",
    "startDateChangeMode",
]);

@Injectable()
export class ClientService {
    private readonly logger = new Logger(ClientService.name);

    constructor(
        private readonly createClientUsecase: CreateClientUsecase,
        private readonly findClientByIdUsecase: FindClientByIdUsecase,
        private readonly listClientsUsecase: ListClientsUsecase,
        private readonly listClientsPaginatedUsecase: ListClientsPaginatedUsecase,
        private readonly updateClientUsecase: UpdateClientUsecase,
        private readonly deleteClientUsecase: DeleteClientUsecase,
        private readonly prismaService: PrismaService,
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
        private readonly systemSettingService: SystemSettingService,
        private readonly documentSnapshotService: EformsignDocumentSnapshotService,
        private readonly messageAutomationIntentService: MessageAutomationIntentService,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional() private readonly triggerService?: MessageTriggerService,
        @Optional() private readonly serviceRecordLinkService?: ServiceRecordLinkService,
        @Optional() private readonly serviceRecordLifecycleService?: ServiceRecordLifecycleService,
        @Optional() private readonly configService?: ConfigService,
        @Optional() private readonly linkMirroredDocumentByPhoneUsecase?: LinkMirroredEformsignDocByPhoneUsecase,
        @Optional() @Inject(CLIENT_AUTOMATION_IMPACT)
        private readonly clientAutomationImpact?: ClientAutomationImpactPort,
        @Optional() private readonly agentAutomationRecordStore?: AgentAutomationRecordStoreService,
        @Optional() private readonly messageAutomationBranchLockService?: MessageAutomationBranchLockService,
        @Optional() private readonly serviceRecordStartDateChangeService?: ServiceRecordStartDateChangeService,
        @Optional() private readonly clientNoteService?: ClientNoteService,
        @Optional() private readonly adminAudit?: AdminAuditEventWriter,
        @Optional() private readonly serviceRecordEndDateChangeService?: ServiceRecordEndDateChangeService,
        @Optional() private readonly clientEndDateChangeService?: ClientEndDateChangeService,
    ) {}

    /**
     * The Korean calendar day of an instant, as the date-only value (midnight UTC)
     * that `@db.Date` columns store and read back. A handover is dated by the day
     * it happens in Korea, not by the UTC date of the instant, which lags KST by
     * up to nine hours.
     */
    private kstCalendarDay(instant: Date): Date {
        return new Date(getKstCalendarDate(instant, 0));
    }

    private async transactionNow(transaction: Prisma.TransactionClient): Promise<Date> {
        if (typeof transaction.$queryRaw === "function") {
            const rows = await transaction.$queryRaw<Array<{ now?: Date }>>(Prisma.sql`
                SELECT CURRENT_TIMESTAMP AS "now"
            `);
            const now = rows[0]?.now;
            if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
        }
        return new Date();
    }

    private async revokeServiceRecordLinkAfterCommit(clientId: number, scheduleId: number): Promise<void> {
        try {
            await this.serviceRecordLinkService?.revoke(scheduleId);
        } catch (error) {
            this.logger.error(
                `[SERVICE_RECORD_LINK_REVOKE_FAILED] 제공기록지 링크 폐기 실패 — 고객 ${clientId}, ` +
                `스케줄 ${scheduleId} 수동 확인 필요: ${error}`,
            );
        }
    }

    /**
     * Runs one phone-link transaction attempt, starting over (each attempt is its own
     * transaction that re-reads the owners) while the locked client set turned out stale.
     * Running out of attempts throws into the caller's failure path.
     */
    private async retryWhilePhoneLinkLockSetChanges(
        runAttempt: () => Promise<unknown>,
    ): Promise<void> {
        for (let attempt = 0; attempt < PHONE_LINK_LOCK_RETRY_LIMIT; attempt += 1) {
            if (await runAttempt() !== PHONE_LINK_LOCK_SET_CHANGED) return;
        }
        throw new Error("Contract document owner kept changing while linking by phone");
    }

    /**
     * Clients that must be locked before any of the documents: those that own one of them and
     * those whose eDocId points at one of them (same branch). Read without a lock; it only
     * chooses which client rows to lock and is re-read once the document locks are held.
     */
    private async findPhoneLinkClientIds(
        transaction: Prisma.TransactionClient,
        branchId: string,
        documentIds: number[],
    ): Promise<number[]> {
        const rows = await transaction.$queryRaw<Array<{ id: number }>>(Prisma.sql`
            SELECT doc.client_id AS id
            FROM eformsign_doc AS doc
            WHERE doc.id IN (${Prisma.join(documentIds)})
              AND doc.client_id IS NOT NULL
            UNION
            SELECT pointer_client.id
            FROM client AS pointer_client
            JOIN eformsign_doc AS pointed_doc
              ON pointed_doc.document_id = pointer_client.e_doc_id
            WHERE pointed_doc.id IN (${Prisma.join(documentIds)})
              AND pointer_client.branch_id = ${branchId}::uuid
        `);
        return (rows ?? []).map((row) => row.id);
    }

    /** Locks the target client and every owner/pointer client of the documents, in id order. */
    private async lockPhoneLinkClients(
        transaction: Prisma.TransactionClient,
        branchId: string,
        targetClientId: number,
        documentIds: number[],
        providerDocumentIds: string[],
    ): Promise<Set<number>> {
        const peekedClientIds = await this.findPhoneLinkClientIds(transaction, branchId, documentIds);
        return this.lockPointerWriteClients(transaction, branchId, targetClientId, peekedClientIds, providerDocumentIds);
    }

    private async lockPointerWriteClients(
        transaction: Prisma.TransactionClient, branchId: string, targetClientId: number,
        otherClientIds: number[], providerDocumentIds: string[], nextPointer?: string | null,
    ): Promise<Set<number>> {
        const peek = await transaction.client.findUnique({ where: { id: targetClientId }, select: { eDocId: true } });
        if (!peek) throw new AuthorityConflictError();
        const documentIds = [...new Set([...providerDocumentIds, peek.eDocId, nextPointer].filter((id): id is string => typeof id === "string"))];
        const changing = nextPointer === undefined || nextPointer !== peek.eDocId;
        const owners = changing ? await discoverAuthorityClientIds(transaction, branchId, documentIds) : [];
        const clientIdsToLock = Array.from(new Set([targetClientId, ...otherClientIds, ...owners]))
            .sort((left, right) => left - right);
        await transaction.$queryRaw(Prisma.sql`
            SELECT id
            FROM client
            WHERE id IN (${Prisma.join(clientIdsToLock)})
              AND branch_id = ${branchId}::uuid
            ORDER BY id
            FOR UPDATE
        `);
        const current = await transaction.client.findUnique({ where: { id: targetClientId }, select: { eDocId: true } });
        if (!current || current.eDocId !== peek.eDocId) throw new AuthorityConflictError();
        if (changing) await assertAuthorityPointerWrite(transaction, { branchId, clientIds: clientIdsToLock, documentIds });
        return new Set(clientIdsToLock);
    }

    private async linkContractDocumentsByPhone(
        branchid: string,
        client: ClientEntity,
        normalizedPhone: string,
    ): Promise<void> {
        const phoneLookupSuffix = normalizedPhone.slice(-PHONE_LOOKUP_SUFFIX_LENGTH);

        try {
            const candidateDocs = await this.prismaService.eformsign_doc.findMany({
                where: {
                    serviceRecordCaseId: null,
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: [...DELETED_DOCUMENT_STATUS_TYPES] },
                    syncStatus: "ready",
                    detailSourceUpdatedDate: { not: null },
                    detailSyncedAt: { not: null },
                    OR: [
                        { customerPhone: normalizedPhone },
                        {
                            customerPhone: null,
                            stepRecipientSms: { contains: phoneLookupSuffix },
                        },
                    ],
                    AND: [
                        {
                            OR: [
                                { branchId: branchid },
                                { branchId: null, clientId: null },
                            ],
                        },
                        {
                            OR: [
                                { documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT },
                                { documentKind: null },
                            ],
                        },
                    ],
                },
                orderBy: [
                    { createdDate: "desc" },
                    { id: "desc" },
                ],
                select: {
                    id: true,
                    documentId: true,
                    clientId: true,
                    branchId: true,
                    documentKind: true,
                    createdDate: true,
                    serviceRecordCaseId: true,
                    templateId: true,
                    stepRecipientSms: true,
                    customerPhone: true,
                    detailPayload: true,
                    detailSourceUpdatedDate: true,
                    detailSyncedAt: true,
                    statusType: true,
                    stepType: true,
                    voidedAt: true,
                },
            });
            const serviceRecordTemplateIds =
                configuredServiceRecordTemplateIds(this.configService);
            let matchingDocs = candidateDocs.filter((doc) =>
                isMatchingContractPhoneCandidate(
                    doc,
                    normalizedPhone,
                    serviceRecordTemplateIds,
                ));
            if (matchingDocs.some((doc) => doc.branchId === null)) {
                const samePhoneClients = await this.prismaService.client.findMany({
                    where: {
                        deletedAt: null,
                        phone: { not: null },
                        branchId: { not: null },
                        OR: [{ phone: { endsWith: phoneLookupSuffix } }],
                    },
                    select: {
                        id: true,
                        branchId: true,
                        phone: true,
                    },
                });
                const exactMatches = samePhoneClients.filter((candidate) =>
                    candidate.branchId !== null
                    && normalizePhone(candidate.phone) === normalizedPhone,
                );
                const uniquelyIdentifiesCurrentClient = exactMatches.length === 1
                    && exactMatches[0]!.id === client.id
                    && exactMatches[0]!.branchId === branchid;
                if (!uniquelyIdentifiesCurrentClient) {
                    matchingDocs = matchingDocs.filter((doc) => doc.branchId === branchid);
                }
            }
            matchingDocs = matchingDocs.filter((doc) => {
                if (doc.clientId !== null && doc.clientId !== client.id) return false;
                if (doc.clientId === client.id) return true;
                // 계약-05: a document not yet linked to this client is linked only in an
                // allowed status. Rows already linked to it are kept in any non-deleted one.
                if (!isEformsignAutoLinkEligibleStatus(doc.statusType, doc.stepType)) return false;
                const detail = toEformsignDocumentDetail(doc.detailPayload);
                const candidate = detail
                    ? extractEformsignContractClientCandidate(detail)
                    : null;
                return detail !== null
                    && compareEformsignClientIdentity(candidate, client, new Date()).length === 0;
            });
            const documentIdsToReassign = matchingDocs
                .filter((doc) => doc.clientId !== client.id && doc.voidedAt === null)
                .map((doc) => doc.id);
            const latestContract = matchingDocs[0];
            // 최신 계약이 파기되었으면 기존 포인터를 유지하고 이전 계약으로 대체하지 않는다.
            const shouldUpdateClientDocument = latestContract !== undefined
                && latestContract.voidedAt === null
                && client.eDocId !== latestContract.documentId;

            if (documentIdsToReassign.length === 0 && !shouldUpdateClientDocument) {
                await this.linkNotReadyContractDocumentsByPhone(
                    branchid,
                    client,
                    normalizedPhone,
                    phoneLookupSuffix,
                );
                return;
            }

            // Owned by the attempt: reset when an attempt starts, set only once the pointer
            // update ran, so the in-memory entity below follows what was actually written.
            let pointerWritten = false;
            await this.retryWhilePhoneLinkLockSetChanges(() => this.prismaService.$transaction(async (transaction) => {
                pointerWritten = false;
                const documentIdsToLock = Array.from(new Set([
                    ...documentIdsToReassign,
                    ...(shouldUpdateClientDocument && latestContract ? [latestContract.id] : []),
                ])).sort((left, right) => left - right);
                // Lock order (project-wide): client row(s) -> eformsign_doc rows (id order) ->
                // case rows. The client rows come first so this link serialises with
                // `linkClientIfActive`, permanent purge and service-record confirmation
                // instead of deadlocking (40P01) against them.
                const lockedClientIds = await this.lockPhoneLinkClients(
                    transaction,
                    branchid,
                    client.id,
                    documentIdsToLock,
                    matchingDocs.filter(doc => documentIdsToLock.includes(doc.id)).map(doc => doc.documentId),
                );
                const lockedDocuments = await transaction.$queryRaw<Array<{ id: number }>>(Prisma.sql`
                    SELECT doc.id
                    FROM eformsign_doc AS doc
                    WHERE doc.id IN (${Prisma.join(documentIdsToLock)})
                      AND (
                          doc.branch_id = ${branchid}::uuid
                          OR (doc.branch_id IS NULL AND doc.client_id IS NULL)
                      )
                      AND doc.status_type NOT IN ('047', '049', '099')
                      AND doc.permanent_purge_requested_at IS NULL
                      AND doc.sync_status = 'ready'
                      AND doc.detail_payload IS NOT NULL
                      AND doc.detail_source_updated_date IS NOT NULL
                      AND doc.detail_synced_at IS NOT NULL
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
                    ORDER BY doc.id
                    FOR UPDATE
                `);
                // The documents are locked, so their owners are stable now. An owner (or a
                // client pointing at one of them) that was not locked above moved between the
                // unlocked read and the document lock; locking it now would invert the order.
                // Nothing has been written yet: start the attempt over.
                const currentClientIds = await this.findPhoneLinkClientIds(
                    transaction,
                    branchid,
                    documentIdsToLock,
                );
                if (currentClientIds.some((id) => !lockedClientIds.has(id))) {
                    return PHONE_LINK_LOCK_SET_CHANGED;
                }
                const lockedDocumentIds = new Set(lockedDocuments.map(({ id }) => id));
                if (documentIdsToLock.some((id) => !lockedDocumentIds.has(id))) {
                    throw new Error("Contract document mirror generation changed");
                }

                // The row lock protects the re-read below from a concurrent mirror
                // write. Do not act on the pre-lock phone projection: a recipient
                // update may have moved this document to another client or branch.
                const lockedCandidates = await transaction.eformsign_doc.findMany({
                    where: { id: { in: documentIdsToLock } },
                    select: {
                        id: true,
                        clientId: true,
                        documentKind: true,
                        serviceRecordCaseId: true,
                        templateId: true,
                        stepRecipientSms: true,
                        customerPhone: true,
                        detailPayload: true,
                        detailSourceUpdatedDate: true,
                        detailSyncedAt: true,
                        statusType: true,
                        stepType: true,
                        voidedAt: true,
                    },
                });
                const lockedCandidateById = new Map(
                    lockedCandidates.map((candidate) => [candidate.id, candidate]),
                );
                const initialCandidateById = new Map(
                    matchingDocs.map((candidate) => [candidate.id, candidate]),
                );
                const reassignIds = new Set(documentIdsToReassign);
                const changedCandidate = documentIdsToLock.some((id) => {
                    const initial = initialCandidateById.get(id);
                    const locked = lockedCandidateById.get(id);
                    return !initial
                        || !locked
                        || locked.voidedAt !== null
                        || (locked.clientId !== null && locked.clientId !== client.id)
                        // Only a document about to be newly linked must be in an allowed
                        // status; the pointer document may already be this client's.
                        || (
                            reassignIds.has(id)
                            && !isEformsignAutoLinkEligibleStatus(locked.statusType, locked.stepType)
                        )
                        || !isMatchingContractPhoneCandidate(
                            locked,
                            normalizedPhone,
                            serviceRecordTemplateIds,
                        )
                        || !sameMirrorGeneration(
                            initial.detailSourceUpdatedDate,
                            initial.detailSyncedAt,
                            locked.detailSourceUpdatedDate,
                            locked.detailSyncedAt,
                        );
                });
                if (changedCandidate) {
                    throw new Error("Contract document candidate changed while locking");
                }

                // The client row is locked, so its identity is stable now. The caller's
                // entity was read before the lock: re-read the locked row and compare every
                // document about to be newly linked against what is stored, not against the
                // earlier snapshot.
                if (documentIdsToReassign.length > 0) {
                    const lockedClient = await transaction.client.findUnique({
                        where: { id: client.id },
                        select: { phone: true, name: true, birthday: true },
                    });
                    if (!lockedClient || normalizePhone(lockedClient.phone) !== normalizedPhone) {
                        throw new Error("Contract document candidate changed while locking");
                    }
                    const now = new Date();
                    for (const id of documentIdsToReassign) {
                        const lockedDetail = toEformsignDocumentDetail(
                            lockedCandidateById.get(id)?.detailPayload ?? null,
                        );
                        const lockedContract = lockedDetail
                            ? extractEformsignContractClientCandidate(lockedDetail)
                            : null;
                        if (
                            lockedDetail === null
                            || compareEformsignClientIdentity(lockedContract, lockedClient, now).length > 0
                        ) {
                            throw new Error("Contract document candidate changed while locking");
                        }
                    }
                }

                if (documentIdsToReassign.length > 0) {
                    const reassigned = await transaction.eformsign_doc.updateMany({
                        where: {
                            id: { in: documentIdsToReassign },
                            permanentPurgeRequestedAt: null,
                            AND: [{ OR: [
                                { statusType: { in: [...EFORMSIGN_AUTO_LINK_ELIGIBLE_STATUS_CODES] } },
                                reviewerTempSaveStorageFilter(),
                            ] }],
                            syncStatus: "ready",
                            detailSourceUpdatedDate: { not: null },
                            detailSyncedAt: { not: null },
                            OR: [
                                { branchId: branchid },
                                { branchId: null, clientId: null },
                            ],
                        },
                        data: {
                            branchId: branchid,
                            clientId: client.id,
                            documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                        },
                    });
                    if (reassigned.count !== documentIdsToReassign.length) {
                        throw new Error("Contract document reassignment was incomplete");
                    }
                }

                // `client.e_doc_id` is unique: another client still pointing at a document that
                // is moving to (or becoming the pointer of) the target would raise P2002 and
                // leave the link undone. Release exactly those pointers, only on clients that
                // are in the locked set (every pointer client of these documents was verified
                // to be above), and only for documents this link hands to the target.
                // D3: a voided contract newer than the pointer candidate means the client has no
                // live contract, so an older document must not take the pointer. Only the
                // pointer is skipped; ownership and the other reassignments proceed.
                const pointerBlockedByVoid = shouldUpdateClientDocument && latestContract !== undefined
                    && await this.hasNewerVoidedContract(transaction, client.id, latestContract);
                const takesPointer = shouldUpdateClientDocument && !pointerBlockedByVoid;
                const releasedDocumentIds = [
                    ...matchingDocs
                        .filter((doc) => documentIdsToReassign.includes(doc.id))
                        .map((doc) => doc.documentId),
                    ...(takesPointer && latestContract ? [latestContract.documentId] : []),
                ];
                const otherLockedClientIds = [...lockedClientIds].filter((id) => id !== client.id);
                if (releasedDocumentIds.length > 0 && otherLockedClientIds.length > 0) {
                    await transaction.client.updateMany({
                        where: {
                            id: { in: otherLockedClientIds },
                            branchId: branchid,
                            eDocId: { in: Array.from(new Set(releasedDocumentIds)) },
                        },
                        data: { eDocId: null },
                    });
                }

                if (takesPointer) {
                    const updated = await transaction.client.updateMany({
                        where: {
                            id: client.id,
                            branchId: branchid,
                        },
                        data: { eDocId: latestContract.documentId },
                    });
                    if (updated.count !== 1) {
                        throw new Error("Client contract pointer update failed");
                    }
                    pointerWritten = true;
                }
                return undefined;
            }));

            if (pointerWritten && latestContract) {
                // SAVED computation: update() re-derives the client's duration.
                const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
                client.update({ eDocId: latestContract.documentId }, calendar);
            }
            if (documentIdsToReassign.length > 0) {
                await this.invalidateContractDocumentSnapshots(
                    branchid,
                    matchingDocs.some((doc) => doc.branchId === null),
                );
            }
            await this.linkNotReadyContractDocumentsByPhone(
                branchid,
                client,
                normalizedPhone,
                phoneLookupSuffix,
            );
        } catch (error) {
            const errorType = error instanceof Error ? error.name : "UnknownError";
            this.logger.error(
                `[CLIENT_CONTRACT_PHONE_LINK_FAILED] 고객 ${client.id} 계약서 자동 연결 실패 (${errorType})`,
            );
        }
    }

    /**
     * D3 fence, read under the client/document locks: whether this client owns a voided
     * contract document newer than `document` ("newer" = later created date, larger id on a
     * tie). Status and purge flags are deliberately ignored - a voided unsigned contract is
     * cancelled in eformsign and later commonly mirrored as deleted; it must keep blocking.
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

    private async linkNotReadyContractDocumentsByPhone(
        branchId: string,
        client: ClientEntity,
        normalizedPhone: string,
        phoneLookupSuffix: string,
    ): Promise<void> {
        if (!this.linkMirroredDocumentByPhoneUsecase) return;

        const candidates = await this.prismaService.eformsign_doc.findMany({
            where: {
                serviceRecordCaseId: null,
                permanentPurgeRequestedAt: null,
                statusType: { notIn: [...DELETED_DOCUMENT_STATUS_TYPES] },
                syncStatus: { not: "ready" },
                OR: [
                    { customerPhone: normalizedPhone },
                    {
                        customerPhone: null,
                        stepRecipientSms: { contains: phoneLookupSuffix },
                    },
                ],
                AND: [
                    {
                        OR: [
                            { branchId },
                            { branchId: null, clientId: null },
                        ],
                    },
                    {
                        OR: [
                            { documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT },
                            { documentKind: null },
                        ],
                    },
                ],
            },
            orderBy: [
                { createdDate: "desc" },
                { id: "desc" },
            ],
            select: {
                documentId: true,
                branchId: true,
            },
        });

        let ownershipChanged = false;
        let includesUnassignedDocument = false;
        for (const candidate of candidates) {
            const result = await this.linkMirroredDocumentByPhoneUsecase.execute(
                candidate.documentId,
                {
                    linkExistingOnly: true,
                    existingClientId: client.id,
                    existingClientBranchId: branchId,
                },
            );
            if (result === "linked") {
                ownershipChanged = true;
                includesUnassignedDocument ||= candidate.branchId === null;
            }
        }
        if (!ownershipChanged) return;

        const persistedClient = await this.prismaService.client.findUnique({
            where: { id: client.id },
            select: { eDocId: true },
        });
        if (persistedClient) {
            // SAVED computation: update() re-derives the client's duration.
            const calendar = await this.holidayCalendar.forBranch(branchId, { fresh: true });
            client.update({ eDocId: persistedClient.eDocId }, calendar);
        }
        await this.invalidateContractDocumentSnapshots(
            branchId,
            includesUnassignedDocument,
        );
    }

    private async invalidateContractDocumentSnapshots(
        branchId: string,
        includesUnassignedDocument: boolean,
    ): Promise<void> {
        await Promise.all([
            this.documentSnapshotService.bumpVersion(branchId).catch(() => {
                this.logger.warn(
                    `Failed to invalidate eformsign snapshots for branch ${branchId}`,
                );
            }),
            ...(includesUnassignedDocument
                ? [this.documentSnapshotService.bumpCompanyEpoch().catch(() => {
                    this.logger.warn(
                        "Failed to invalidate headquarters eformsign snapshots",
                    );
                })]
                : []),
        ]);
    }

    private mapServiceStatusToBadge(status: string | null, serviceRecordOverdue = false): {
        status: ClientBadgeStatus;
        label: string;
        tone: ClientBadgeTone;
    } {
        switch (status) {
            case SERVICE_STATUS.PRE_BOOKING:
                return { status: "preBooking", label: "예약 전", tone: "neutral" };
            case SERVICE_STATUS.ACTIVE:
                return { status: "active", label: "진행중", tone: "primary" };
            case SERVICE_STATUS.WAITING:
                return { status: "pending", label: "대기", tone: "warning" };
            case SERVICE_STATUS.REPLACEMENT_REQUESTED:
                return { status: "terminated", label: "교체 요청", tone: "danger" };
            case SERVICE_STATUS.TERMINATED:
                return { status: "terminated", label: "중단", tone: "danger" };
            case SERVICE_STATUS.COMPLETED:
                return serviceRecordOverdue
                    ? { status: "recordIncomplete", label: "기록 미완료", tone: "warning" }
                    : { status: "completed", label: "완료", tone: "success" };
            default:
                return { status: "pending", label: "-", tone: "warning" };
        }
    }

    /**
     * Latest non-service-record contract document per client. The selection rule lives in
     * `selectCurrentContractDocument`, shared with the receipt-link automatic path and the
     * repository's digest/filter lookups, so every screen and message judges the same "current"
     * contract.
     */
    private async findLatestContractByClientId(
        clientIds: number[],
    ): Promise<Map<number, LatestContractSignal>> {
        return findLatestContractSignalsByClientId(
            this.prismaService,
            configuredServiceRecordTemplateIds(this.configService),
            clientIds,
        );
    }

    /** Whether a client's latest contract document is still active (see `isActiveContractSignal`). */
    private isActiveContractDocument(contract: LatestContractSignal | undefined): boolean {
        return isActiveContractSignal(contract);
    }

    private async findHasActiveContractDocumentByClientId(
        clientIds: number[],
    ): Promise<Map<number, boolean>> {
        const latestContractMap = await this.findLatestContractByClientId(clientIds);

        return new Map(
            [...latestContractMap].map(([clientId, contract]) => [
                clientId,
                this.isActiveContractDocument(contract),
            ]),
        );
    }

    /**
     * Single source of truth for "this client's contract needs attention".
     * The `contract_required` badge, the dashboard list and the
     * `/clients/alerts` sidebar feed all read this, so every surface agrees.
     *
     * An active document (created/requested/opened/completed — see
     * `ACTIVE_DOCUMENT_STATUSES`) already means a contract exists, so no action
     * is required even if the customer has not signed yet. Only a client with
     * no active document — none at all, or the latest one rejected/revoked/
     * deleted — needs a contract sent, and only within the send window. Windows
     * are counted in KR business days, so a weekend or holiday does not
     * silently eat the warning time.
     *
     * Deliberately excludes 교체 요청: a replacement is unrelated to whether a
     * contract exists, so it must not suppress the contract badge.
     */
    private computeContractActionRequired(params: {
        clientId?: number;
        serviceStatus: string | null;
        startDate: Date | null;
        endDate: Date | null;
        hasActiveContractDocument: boolean;
        now?: Date;
    }, calendar: KrBusinessDayCalendar): ClientActionRequired | null {
        return isContractSendRequired(params, calendar, (clientId) => this.warnCalendarSkip(clientId))
            ? { reason: "발송 필요", priority: 3 }
            : null;
    }

    /**
     * A client whose dates fall outside the supported/synced holiday-calendar range cannot be
     * judged by business days. It is skipped from those counts instead of failing the request.
     * Logs the client id only (no PII).
     */
    private warnCalendarSkip(clientId: number | undefined): void {
        this.logger.warn(
            `Skipping business-day contract check for client ${clientId ?? "unknown"}: a date is outside the supported holiday calendar range`,
        );
    }

    /** Contract attention plus the non-contract 교체 요청 alert, which outranks it. */
    private computeActionRequired(params: {
        clientId?: number;
        serviceStatus: string | null;
        startDate: Date | null;
        endDate: Date | null;
        hasActiveContractDocument: boolean;
        now?: Date;
    }, calendar: KrBusinessDayCalendar): ClientActionRequired | null {
        if (params.serviceStatus === SERVICE_STATUS.REPLACEMENT_REQUESTED) {
            return { reason: "교체 요청", priority: 1 };
        }

        return this.computeContractActionRequired(params, calendar);
    }

    /**
     * A completed contract can no longer change, so an edit to a field the contract
     * holds leaves the two apart. Keep that on a client note for the 정보 불일치 badge.
     */
    private async recordContractInfoChangeInTransaction(
        transaction: Prisma.TransactionClient,
        branchid: string,
        clientId: number,
        before: ContractInfoSnapshot,
        actorUserId: string | null | undefined,
    ): Promise<void> {
        return recordContractInfoChangeInTransaction(transaction, this.clientNoteService, this.configService, branchid, clientId, before, actorUserId);
    }

    /** The client's contract fields (eformsign prefill) as stored inside the caller's transaction. */
    private async readContractInfoInTransaction(
        transaction: Prisma.TransactionClient,
        clientId: number,
    ): Promise<ContractInfoSnapshot | null> {
        return readContractInfoInTransaction(transaction, clientId);
    }

    private buildClientBadges(params: {
        /** An open note says the client's info changed after its current contract was completed. */
        contractInfoMismatch?: boolean;
        contractActionRequired: ClientActionRequired | null;
        /** The current contract is 040/045 (철회 요청됨): still live, cancellation only requested. */
        contractRevokeRequested: boolean;
        serviceStatus: string | null;
        /** Completed by the dates, but the service record is incomplete: shown as 기록 미완료. */
        serviceRecordOverdue?: boolean;
        breastPump: boolean;
        careCenter: boolean | null;
    }): ClientBadge[] {
        const badges: ClientBadge[] = [];

        // First, so the list card shows its warning icon in the status slot: the
        // completed contract can no longer change and staff must check it by hand.
        if (params.contractInfoMismatch) {
            badges.push({
                key: "contract_info_mismatch",
                status: "review",
                label: "정보 불일치",
                tone: "warning",
                priority: 5,
            });
        }

        if (params.contractActionRequired) {
            badges.push({
                key: "contract_required",
                status: "terminated",
                label: "계약서 필요",
                tone: "danger",
                priority: 10,
            });
        }

        // Same condition and order as the shared fallback (`legacyClientBadges`): an active
        // service whose live contract has a pending cancellation gets a warning-toned
        // contract_status badge right after (never instead of) the contract_required slot.
        if (params.contractRevokeRequested && params.serviceStatus === SERVICE_STATUS.ACTIVE) {
            badges.push({
                key: "contract_status",
                status: "review",
                label: "철회 요청됨",
                tone: "warning",
                priority: 15,
            });
        }

        if (params.breastPump) {
            badges.push({
                key: "breast_pump",
                status: "breastPump",
                label: "유축기 대여",
                tone: "primary",
                priority: 20,
            });
        }

        const serviceBadge = this.mapServiceStatusToBadge(params.serviceStatus, params.serviceRecordOverdue);
        badges.push({
            key: "service_status",
            status: serviceBadge.status,
            label: serviceBadge.label,
            tone: serviceBadge.tone,
            priority: 30,
        });

        if (params.careCenter) {
            badges.push({
                key: "care_center",
                status: "careCenter",
                label: "조리원 이용",
                tone: "primary",
                priority: 40,
            });
        }

        return badges.sort((left, right) => left.priority - right.priority);
    }

    private async assertAllowedEmployees(
        branchid: string,
        primaryEmployeeId: number | null,
        secondaryEmployeeId: number | null,
        transaction: Prisma.TransactionClient,
        retainedEmployeeIds?: ReadonlySet<number>,
        employeesAlreadyLocked = false,
        configuredEmployeeIds?: number[],
    ): Promise<void> {
        assertEmployeeAssignmentShape(primaryEmployeeId, secondaryEmployeeId);
        if (primaryEmployeeId === null) return;

        const employeeIds = configuredEmployeeIds ?? [primaryEmployeeId, secondaryEmployeeId].filter(
            (employeeId): employeeId is number => employeeId !== null,
        );
        if (!employeesAlreadyLocked) {
            await lockEmployeesForScheduleWrite(
                transaction,
                branchid,
                [...employeeIds, ...(retainedEmployeeIds ? [...retainedEmployeeIds] : [])],
            );
        }
        const employees: EmployeeAssignmentCandidate[] = await transaction.employee.findMany({
            where: {
                id: { in: employeeIds },
                branchId: branchid,
            },
            select: {
                id: true,
                branchId: true,
                deletedAt: true,
                openToNextWork: true,
            },
        });
        assertStaffEligibility(branchid, employeeIds, employees, retainedEmployeeIds);
    }

    private async syncEmployeeAssignment(branchid: string, params: {
        clientId: number;
        primaryEmployeeId?: number;
        secondaryEmployeeId?: number | null;
        workAddress: string;
        startDate: Date;
        endDate: Date;
        applyMessageAutomation: boolean;
        /** The branch calendar, read fresh before the caller opened this transaction. */
        calendar: KrBusinessDayCalendar;
    }): Promise<{ createdScheduleId: number | null; replacedScheduleId: number | null }> {
        const intentAt = new Date();
        const ordinaryMutationId = randomUUID();
        const newSchedule = await this.withRecordLinkWrite(branchid, async (transaction) => {
            // The common policy rereads every historical schedule after the
            // client lock and locks the complete employee union (including the
            // requested providers) before any case or schedule write. This
            // prevents ensureForClient from discovering a lower-id historical
            // employee after the case lock and creating a cross-client cycle.
            await lockServiceRecordWriteSet(transaction, {
                branchId: branchid,
                clientId: params.clientId,
                employeeIds: [params.primaryEmployeeId, params.secondaryEmployeeId],
            });
            const currentSchedule = await transaction.employee_schedule.findFirst({
                where: { clientId: params.clientId, branchId: branchid, replaced: false },
                orderBy: { id: "desc" },
            });
            const currentPrimaryEmployeeId = currentSchedule?.primaryEmployeeId ?? null;
            const currentSecondaryEmployeeId = currentSchedule?.secondaryEmployeeId ?? null;
            const newPrimaryEmployeeId = params.primaryEmployeeId ?? currentPrimaryEmployeeId;
            const newSecondaryEmployeeId = params.secondaryEmployeeId !== undefined
                ? params.secondaryEmployeeId
                : currentSecondaryEmployeeId;

            if (
                newPrimaryEmployeeId === currentPrimaryEmployeeId &&
                newSecondaryEmployeeId === currentSecondaryEmployeeId
            ) {
                return null;
            }

            const scope = { branchId: branchid, clientId: params.clientId };
            const snapshot = (await loadClientAllocations(transaction, branchid, [params.clientId])).get(params.clientId);
            const allocation = await planLegacyClientAllocation(transaction, snapshot, {
                primaryEmployeeId: params.primaryEmployeeId, secondaryEmployeeId: params.secondaryEmployeeId,
            }, true);
            assertEmployeeAssignmentShape(newPrimaryEmployeeId, newSecondaryEmployeeId);
            if (newPrimaryEmployeeId === null) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/primaryEmployeeId",
                    code: "REQUIRED",
                    detail: "배정을 만들려면 주 담당 인력이 필요해요.",
                    location: "body",
                }));
            }

            const retainedEmployeeIds = new Set(
                (snapshot ? allocationProjection(snapshot).providers.map(({ employeeId }) => employeeId)
                    : [currentPrimaryEmployeeId, currentSecondaryEmployeeId])
                    .filter((employeeId): employeeId is number => employeeId !== null),
            );
            await this.assertAllowedEmployees(
                branchid,
                newPrimaryEmployeeId,
                newSecondaryEmployeeId,
                transaction,
                retainedEmployeeIds,
                true,
                allocation?.providers.map(({ employeeId }) => employeeId),
            );
            // One handover instant for the whole transaction. The outgoing row has to
            // end on exactly the day the incoming row starts, so the clock is read
            // once here rather than per write, where the two could straddle midnight.
            const handover = currentSchedule
                ? ((): { outgoingEndDate: Date; startDate: Date; endDate: Date } => {
                    const outgoingEndDate = employeeScheduleReplacementEndDate(
                        this.kstCalendarDay(new Date()),
                        currentSchedule.startDate,
                    );
                    return {
                        outgoingEndDate,
                        ...employeeScheduleHandoverPeriod({
                            replacementAt: outgoingEndDate,
                            contractStartDate: params.startDate,
                            contractEndDate: params.endDate,
                        }),
                    };
                })()
                : null;
            // A first assignment keeps the contract period; only a handover moves the start.
            const incomingStartDate = handover?.startDate ?? params.startDate;
            const incomingEndDate = handover?.endDate ?? params.endDate;
            await assertNoActiveEmployeeScheduleOverlap(transaction, {
                branchId: branchid,
                clientId: params.clientId,
                primaryEmployeeId: newPrimaryEmployeeId,
                secondaryEmployeeId: newSecondaryEmployeeId,
                startDate: incomingStartDate,
                endDate: incomingEndDate,
                replaced: false,
                excludeScheduleId: currentSchedule?.id,
            });
            if (currentSchedule && handover) {
                await this.agentAutomationRecordStore?.appendScheduleWriteFence(transaction, {
                    branchId: branchid,
                    clientId: params.clientId,
                    mutationId: ordinaryMutationId,
                    scheduleIds: [currentSchedule.id],
                });
                await transaction.employee_schedule.update({
                    where: { id: currentSchedule.id },
                    data: {
                        replaced: true,
                        endDate: handover.outgoingEndDate,
                    },
                });
            }
            const newSchedule = await transaction.employee_schedule.create({
                data: {
                    clientId: params.clientId,
                    branchId: branchid,
                    primaryEmployeeId: newPrimaryEmployeeId,
                    secondaryEmployeeId: newSecondaryEmployeeId,
                    workAddress: params.workAddress,
                    startDate: incomingStartDate,
                    endDate: incomingEndDate,
                    replaced: false,
                },
            });
            if (allocation) await persistClientAllocation(transaction, scope, allocation, newSchedule.id, currentSchedule?.id ?? null);
            await this.serviceRecordLinkService?.observeAssignmentInTransaction?.(transaction, branchid, newSchedule.id);
            if (params.applyMessageAutomation) {
                await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                    branchId: branchid,
                    clientId: params.clientId,
                    scheduleId: newSchedule.id,
                    includePast: true,
                    intentAt,
                });
            }
            await this.serviceRecordLifecycleService?.ensureAllForClient(
                params.clientId,
                transaction,
                params.calendar,
            );
            return {
                schedule: newSchedule,
                replacedScheduleId: currentSchedule?.id ?? null,
            };
        });

        if (newSchedule === null) {
            return { createdScheduleId: null, replacedScheduleId: null };
        }

        return {
            createdScheduleId: newSchedule.schedule.id,
            replacedScheduleId: newSchedule.replacedScheduleId,
        };
    }

    async getBabyRecordCapability(branchId: string): Promise<{ enabled: boolean }> {
        if (!branchId) throw codeOnlyProblemException("ACCESS_DENIED");
        return { enabled: true };
    }

    async create(branchid: string, params: ClientAllocationInput & {
        name: string;
        primaryEmployeeId?: number | null;
        secondaryEmployeeId?: number | null;
        address?: string | null;
        phone?: string | null;
        type?: string | null;
        duration?: number | null;
        allowBusinessDayMismatch?: boolean;
        confirmedUnavailableEmployeeIds?: readonly number[];
        fullPrice?: string | null;
        grant?: string | null;
        actualPrice?: string | null;
        startDate?: string | null;
        endDate?: string | null;
        copaymentReceivedDate?: string | null;
        careCenter: boolean | null;
        voucherClient: boolean;
        birthday?: string | null;
        dueDate?: string | null;
        birthDate?: string | null;
        serviceStatus?: string | null;
        breastPump: boolean;
        /** Per-client service-day policy; omitted means weekday-only. */
        allowSaturdayService?: boolean;
        allowSundayService?: boolean;
        allowHolidayService?: boolean;
        eDocId?: string | null;
        areaId?: string | null;
        suppressGreetingSms?: boolean;
        applyMessageAutomation?: boolean;
        /** Persisted per-client SMS switch; an explicit value wins over `applyMessageAutomation`. */
        smsAutomationEnabled?: boolean;
        reuseExistingClient?: boolean;
        source?: string;
    }): Promise<ClientEntity> {
        // Reject malformed identity input before settings lookups, duplicate
        // checks, automation, or any other write/provider side effect.
        assertClientPhoneInput(params.phone);
        const configured = hasAllocationInput(params);
        assertAllocationStaffInput(params);
        const startDate = parseClientDate(params.startDate, "startDate") ?? null;
        const endDate = parseClientDate(params.endDate, "endDate") ?? null;
        const dueDate = parseClientDate(params.dueDate, "dueDate") ?? null;
        const birthDate = parseClientDate(params.birthDate, "birthDate") ?? null;
        mergeAndValidateClientServicePeriod(null, { startDate, endDate });
        // SAVED computation: the derived duration is persisted.
        const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
        // The client's own service days decide which days count toward the
        // duration; the plain branch calendar still serves the lifecycle calls below.
        const derivedDuration = deriveClientDuration(
            startDate,
            endDate,
            calendar.withServiceDays(serviceDayPolicyOf(params)),
        );
        // On create there is no prior duration to clear, so an explicit null
        // carries the same "no opinion" as an omitted field and the count is
        // derived from the dates. Only a supplied number is checked against
        // them. Update keeps null's distinct explicit-clear meaning.
        assertClientDurationMatchesDates(params.duration ?? undefined, derivedDuration, params.allowBusinessDayMismatch);
        // A supplied duration is authoritative; the date-derived count is
        // only a fallback when the caller does not supply one.
        const duration = params.duration ?? derivedDuration ?? null;
        assertAllowedServiceStatus(params.serviceStatus);
        if (params.serviceStatus === SERVICE_STATUS.TERMINATED) {
            throw codeOnlyProblemException("CLIENT_SERVICE_STATUS_INVALID", { reason: "terminated_on_create" });
        }
        // 중단 cannot be chosen at creation. 대기/진행/완료 are date-derived
        // and only hold for a confirmed booking, so choosing one at creation
        // confirms the booking in the same create transaction. Contract
        // auto-registration sends a date-derived hint, not an admin's choice,
        // so it stays unconfirmed.
        const confirmBookingOnCreate = params.source !== CONTRACT_AUTO_REGISTRATION_SOURCE
            && (params.serviceStatus === SERVICE_STATUS.WAITING
                || params.serviceStatus === SERVICE_STATUS.ACTIVE
                || params.serviceStatus === SERVICE_STATUS.COMPLETED);
        if (confirmBookingOnCreate && (!startDate || !endDate)) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/serviceStatus",
                code: "INVALID_VALUE",
                detail: "대기·진행·완료로 등록하려면 서비스 시작일과 종료일을 먼저 입력해 주세요.",
                location: "body",
            }));
        }
        await assertAllowedClientArea(this.prismaService, branchid, params.areaId);

        let suppressGreetingSms = params.suppressGreetingSms ?? false;
        const configuredPreBooking = configured && getEffectiveClientServiceStatus(
            params.serviceStatus ?? null, startDate, endDate, confirmBookingOnCreate ? new Date() : null,
        ) === SERVICE_STATUS.PRE_BOOKING;
        const applyMessageAutomation = params.applyMessageAutomation ?? true;
        const applyScheduleMessageAutomation = applyMessageAutomation && !configuredPreBooking;
        // The create-time intent gating above stays keyed to applyMessageAutomation;
        // the persisted flag prefers the explicit field.
        const smsAutomationEnabled = params.smsAutomationEnabled ?? params.applyMessageAutomation ?? true;
        if (params.source === CONTRACT_AUTO_REGISTRATION_SOURCE) {
            const autoRegistrationEnabled = await this.systemSettingService
                .getClientAutoRegistrationEnabled(branchid);
            if (!autoRegistrationEnabled) {
                throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: "자동 고객 등록이 꺼져 있습니다. 고객을 먼저 등록한 뒤 계약서를 생성해 주세요." });
            }
            const greetingEnabled = await this.systemSettingService
                .getGreetingOnAutoRegistrationEnabled(branchid);
            suppressGreetingSms = !greetingEnabled;
        }

        const { normalizedPhone, existingClient: existing } = await findClientByNormalizedPhone(
            this.clientRepository,
            branchid,
            params.phone,
        );
        if (existing && normalizedPhone) {
            if (params.reuseExistingClient !== true || configured) {
                // 소비자는 공개 코드로 중복을 식별한다. 재사용 대상 id 페이로드는
                // 의도적으로 제거된다(서버 재사용 분기는 그대로 유지).
                throw new ConflictException(clientProblemBody("CLIENT_PHONE_ALREADY_REGISTERED", {
                    pointer: "/phone",
                    code: "INVALID_VALUE",
                    detail: "같은 전화번호의 고객이 이미 등록되어 있습니다.",
                    location: "body",
                }));
            }
            this.logger.log(`[Client] Reusing existing client ${existing.id} for duplicate phone in branch ${branchid}`);
            if (params.smsAutomationEnabled !== undefined) {
                // Only an explicitly supplied value touches a reused client's flag.
                await this.prismaService.client.updateMany({
                    where: { id: existing.id, branchId: branchid },
                    data: { smsAutomationEnabled: params.smsAutomationEnabled },
                });
                existing.smsAutomationEnabled = params.smsAutomationEnabled;
            }
            // Same rule for the service-day flags: only an explicitly supplied
            // flag changes a reused client; omitted flags keep their stored values.
            // The locked flag write preserves existing session dates and periods.
            const reusedServiceDayPatch: {
                allowSaturdayService?: boolean;
                allowSundayService?: boolean;
                allowHolidayService?: boolean;
            } = {};
            if (typeof params.allowSaturdayService === "boolean") reusedServiceDayPatch.allowSaturdayService = params.allowSaturdayService;
            if (typeof params.allowSundayService === "boolean") reusedServiceDayPatch.allowSundayService = params.allowSundayService;
            if (typeof params.allowHolidayService === "boolean") reusedServiceDayPatch.allowHolidayService = params.allowHolidayService;
            if (Object.keys(reusedServiceDayPatch).length > 0) {
                await this.applyReusedClientServiceDays(branchid, existing.id, reusedServiceDayPatch);
                Object.assign(existing, reusedServiceDayPatch);
            }
            if (params.primaryEmployeeId !== undefined || params.secondaryEmployeeId !== undefined) {
                const assignment = await this.syncEmployeeAssignment(branchid, {
                    clientId: existing.id,
                    primaryEmployeeId: params.primaryEmployeeId ?? undefined,
                    secondaryEmployeeId: params.secondaryEmployeeId,
                    workAddress: params.address ?? existing.address ?? "",
                    startDate: startDate ?? existing.startDate ?? new Date(),
                    endDate: endDate ?? existing.endDate ?? new Date(Date.now() + DEFAULT_SERVICE_PERIOD_MS),
                    applyMessageAutomation,
                    calendar,
                });
                if (assignment.replacedScheduleId !== null) {
                    await this.revokeServiceRecordLinkAfterCommit(
                        existing.id,
                        assignment.replacedScheduleId,
                    );
                }
                if (assignment.createdScheduleId !== null) {
                    if (!applyMessageAutomation) {
                        await this.scheduleFreshRecordLink(assignment.createdScheduleId);
                    }
                    if (applyMessageAutomation) {
                        await this.messageAutomationIntentService.fulfillScheduleIntent({
                            branchId: branchid,
                            scheduleId: assignment.createdScheduleId,
                            includePast: true,
                        }).catch((error) => {
                            this.logger.error(`Failed to fulfill assignment message intent: ${error}`);
                        });
                    }
                }
            } else {
                // A duplicate-phone reuse without an assignment still needs a
                // service-record case. Keep lifecycle initialization inside its
                // own owning transaction so the lifecycle service can lock and
                // reread the client/schedule set before any case repair.
                await this.prismaService.$transaction(async (transaction) => {
                    await this.serviceRecordLifecycleService?.ensureAllForClient(existing.id, transaction, calendar);
                });
            }
            await this.linkContractDocumentsByPhone(branchid, existing, normalizedPhone);
            return this.attachAllocation(branchid, existing);
        }

        const normalizedPricing = normalizeClientPricing({
            voucherClient: params.voucherClient,
            type: params.type ?? null,
            fullPrice: params.fullPrice ?? null,
            grant: params.grant ?? null,
            actualPrice: params.actualPrice ?? null,
        });

        const createParams = {
            name: params.name,
            address: params.address ?? null,
            phone: params.phone ?? null,
            type: normalizedPricing.type,
            duration,
            allowBusinessDayMismatch: params.allowBusinessDayMismatch,
            fullPrice: normalizedPricing.fullPrice,
            grant: normalizedPricing.grant,
            actualPrice: normalizedPricing.actualPrice,
            startDate: startDate,
            endDate: endDate,
            copaymentReceivedDate: params.copaymentReceivedDate,
            careCenter: params.careCenter,
            voucherClient: params.voucherClient,
            birthday: params.birthday ?? null,
            dueDate,
            birthDate,
            serviceStatus: params.serviceStatus ?? null,
            bookingConfirmedAt: confirmBookingOnCreate ? new Date() : null,
            breastPump: params.breastPump,
            allowSaturdayService: params.allowSaturdayService ?? false,
            allowSundayService: params.allowSundayService ?? false,
            allowHolidayService: params.allowHolidayService ?? false,
            eDocId: params.eDocId ?? null,
            areaId: params.areaId ?? null,
            suppressGreetingSms,
            smsAutomationEnabled,
        };

        const requestedProviders = Array.isArray(params.providers) ? params.providers : [];
        const primaryEmployeeId = configured
            ? requestedProviders.find((provider) => provider?.slot === 0)?.employeeId ?? null
            : params.primaryEmployeeId ?? null;
        const secondaryEmployeeId = configured
            ? requestedProviders.find((provider) => provider?.slot === 1)?.employeeId ?? null
            : params.secondaryEmployeeId ?? null;
        if (!configured) assertEmployeeAssignmentShape(primaryEmployeeId, secondaryEmployeeId);

        let client: ClientEntity;
        let createdScheduleId: number | null = null;
        const automationIntentAt = new Date();
        if (primaryEmployeeId !== null) {
            const result = await this.withRecordLinkWrite(branchid, async (transaction) => {
                const allocation = configured ? await planClientAllocation(transaction, params, createParams) : null;
                const prelockedAuthorityOwnerIds = createParams.eDocId === null ? []
                    : await discoverAuthorityClientIds(transaction, branchid, [createParams.eDocId]);
                if (prelockedAuthorityOwnerIds.length) await assertAuthorityPointerWrite(transaction, {
                    branchId: branchid, clientIds: prelockedAuthorityOwnerIds, documentIds: [createParams.eDocId!],
                });
                const employeeIds = allocation?.providers.map(({ employeeId }) => employeeId)
                    ?? [primaryEmployeeId, secondaryEmployeeId].filter((employeeId): employeeId is number => employeeId !== null);
                await lockEmployeesForScheduleWrite(transaction, branchid, employeeIds);
                const selectedEmployees = await transaction.employee.findMany({
                    where: {
                        id: { in: employeeIds },
                        branchId: branchid,
                    },
                    select: {
                        id: true,
                        name: true,
                        branchId: true,
                        deletedAt: true,
                        openToNextWork: true,
                    },
                });
                const uniqueEmployeeIds = new Set(employeeIds);
                if (
                    selectedEmployees.length !== uniqueEmployeeIds.size
                    || selectedEmployees.some((employee) => employee.deletedAt !== null)
                ) {
                    assertStaffEligibility(branchid, employeeIds, selectedEmployees);
                }
                const unavailableEmployees = selectedEmployees
                    .filter((employee) => employee.openToNextWork === false)
                    .map((employee) => ({ id: employee.id, name: employee.name }))
                    .sort((left, right) => left.id - right.id);
                const confirmedIds = params.confirmedUnavailableEmployeeIds === undefined
                    ? null
                    : [...params.confirmedUnavailableEmployeeIds].sort((left, right) => left - right);
                const currentUnavailableIds = unavailableEmployees.map((employee) => employee.id);
                const confirmationMatches = confirmedIds !== null
                    && confirmedIds.length === currentUnavailableIds.length
                    && confirmedIds.every((employeeId, index) => employeeId === currentUnavailableIds[index]);

                if (unavailableEmployees.length > 0 && !confirmationMatches) {
                    throw new ConflictException({
                        code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED",
                        unavailableEmployees,
                    });
                }
                if (confirmationMatches && currentUnavailableIds.length > 0) {
                    await transaction.employee.updateMany({
                        where: {
                            id: { in: currentUnavailableIds },
                            branchId: branchid,
                            deletedAt: null,
                            openToNextWork: false,
                        },
                        data: { openToNextWork: true },
                    });
                }
                await this.assertAllowedEmployees(
                    branchid,
                    primaryEmployeeId,
                    secondaryEmployeeId,
                    transaction,
                    undefined,
                    true,
                    allocation?.providers.map(({ employeeId }) => employeeId),
                );
                const initialScheduleStartDate = startDate ?? new Date();
                const initialScheduleEndDate = endDate ?? new Date(Date.now() + DEFAULT_SERVICE_PERIOD_MS);
                await assertNoActiveEmployeeScheduleOverlap(transaction, {
                    branchId: branchid,
                    primaryEmployeeId,
                    secondaryEmployeeId,
                    startDate: initialScheduleStartDate,
                    endDate: initialScheduleEndDate,
                    replaced: false,
                });
                const created = await this.createClientUsecase.executeWithInitialSchedule(branchid, createParams, {
                    primaryEmployeeId,
                    secondaryEmployeeId,
                    workAddress: params.address ?? "",
                    startDate: initialScheduleStartDate,
                    endDate: initialScheduleEndDate,
                }, transaction, calendar, prelockedAuthorityOwnerIds);
                if (allocation) await persistClientAllocation(transaction, { branchId: branchid, clientId: created.client.id }, allocation, created.scheduleId);
                if (!configuredPreBooking) {
                    await this.serviceRecordLinkService?.observeAssignmentInTransaction?.(transaction, branchid, created.scheduleId);
                }
                if (applyMessageAutomation) {
                    await this.messageAutomationIntentService.persistClientIntent(transaction, {
                        branchId: branchid,
                        clientId: created.client.id,
                        includePast: true,
                        suppressGreeting: suppressGreetingSms,
                        intentAt: automationIntentAt,
                    });
                }
                if (applyScheduleMessageAutomation) {
                    await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                        branchId: branchid,
                        clientId: created.client.id,
                        scheduleId: created.scheduleId,
                        includePast: true,
                        intentAt: automationIntentAt,
                    });
                }
                await this.serviceRecordLifecycleService?.ensureAllForClient(
                    created.client.id,
                    transaction,
                    calendar,
                );
                return created;
            });
            client = result.client;
            createdScheduleId = result.scheduleId;
        } else {
            client = await this.withRecordLinkWrite(branchid, async (transaction) => {
                const allocation = configured ? await planClientAllocation(transaction, params, createParams) : null;
                const created = await this.createClientUsecase.execute(
                    branchid,
                    createParams,
                    transaction,
                    calendar,
                );
                if (allocation) await persistClientAllocation(transaction, { branchId: branchid, clientId: created.id }, allocation, null);
                if (applyMessageAutomation) {
                    await this.messageAutomationIntentService.persistClientIntent(transaction, {
                        branchId: branchid,
                        clientId: created.id,
                        includePast: true,
                        suppressGreeting: suppressGreetingSms,
                        intentAt: automationIntentAt,
                    });
                }
                await this.serviceRecordLifecycleService?.ensureAllForClient(
                    created.id,
                    transaction,
                    calendar,
                );
                return created;
            });
        }

        if (normalizedPhone) {
            await this.linkContractDocumentsByPhone(branchid, client, normalizedPhone);
        }

        if (applyMessageAutomation) {
            await this.messageAutomationIntentService.fulfillClientIntent({
                branchId: branchid,
                clientId: client.id,
                includePast: true,
                suppressGreeting: suppressGreetingSms,
            }).catch((error) => {
                this.logger.error(`Failed to fulfill client message intent: ${error}`);
            });
        }
        if (createdScheduleId !== null && applyScheduleMessageAutomation) {
            await this.messageAutomationIntentService.fulfillScheduleIntent({
                branchId: branchid,
                scheduleId: createdScheduleId,
                includePast: true,
            }).catch((error) => {
                this.logger.error(`Failed to fulfill assignment message intent: ${error}`);
            });
        }
        if (createdScheduleId !== null && !applyMessageAutomation && confirmBookingOnCreate) {
            await this.scheduleFreshRecordLink(createdScheduleId);
        }

        return this.attachAllocation(branchid, client);
    }

    private async attachAllocation(branchId: string, client: ClientEntity): Promise<ClientEntity & Partial<ClientAllocationProjection>> {
        const snapshot = (await loadClientAllocations(this.prismaService, branchId, [client.id])).get(client.id);
        return snapshot ? Object.assign(client, allocationProjection(snapshot)) : client;
    }

    private async attachUpdatedClient(branchId: string, client: ClientEntity) {
        const [{ finalizedClientIds, completedClientIds }, allocation] = await Promise.all([
            this.loadClientServiceRecordStatus([client.id]),
            this.attachAllocation(branchId, client),
        ]);
        return Object.assign(allocation, {
            serviceRecordFinalized: finalizedClientIds.has(client.id),
            serviceRecordCompleted: completedClientIds.has(client.id),
        });
    }

    async findAll(branchid: string): Promise<ClientWithEmployees[]> {
        const clients = await this.listClientsUsecase.execute(branchid);
        return this.attachEmployeesToClients(clients, branchid);
    }

    async findAllPaginated(
        branchid: string,
        page: number,
        limit: number,
        search?: string,
        tab?: ClientListTab,
        clientIds?: readonly number[],
    ): Promise<PaginatedClientWithEmployees> {
        const now = new Date();
        const result = await this.listClientsPaginatedUsecase.execute(
            branchid, page, limit, search, tab, now, ...(clientIds ? [clientIds] : []),
        );
        const clientsWithEmployees = await this.attachEmployeesToClients(result.data, branchid, {
            now,
            recordCompletion: result.recordCompletion,
        });
        return {
            data: clientsWithEmployees,
            total: result.total,
            page: result.page,
            limit: result.limit,
            totalPages: result.totalPages,
        };
    }

    async getListSummary(branchid: string, search?: string): Promise<ClientListSummary> {
        if (!this.clientRepository.getListSummary) {
            throw new Error("Client list summary repository capability is not configured");
        }
        return this.clientRepository.getListSummary(branchid, search);
    }

    async checkPhoneExists(branchid: string, phone: string | null | undefined): Promise<boolean> {
        const normalizedPhone = normalizePhone(phone);
        if (!normalizedPhone) return false;

        const existing = await this.clientRepository.findByPhone(branchid, normalizedPhone);
        return existing !== null;
    }

    async findById(branchid: string, id: number): Promise<ClientWithEmployees | null> {
        const client = await this.findClientByIdUsecase.execute(branchid, id);
        if (!client) return null;

        const [withEmployees] = await this.attachEmployeesToClients([client], branchid);
        return withEmployees ?? null;
    }

    async findByFilter(branchid: string, filter: string): Promise<ClientWithEmployees[]> {
        const now = new Date();
        let clients: ClientEntity[];

        switch (filter) {
            case 'starting-soon':
                clients = await this.clientRepository.findStartingWithinDays(
                    branchid,
                    FILTER_DAYS_THRESHOLD
                );
                break;
            case 'ending-soon':
                clients = await this.clientRepository.findEndingWithinDays(
                    branchid,
                    FILTER_DAYS_THRESHOLD,
                    now,
                );
                break;
            case 'incomplete-contracts':
                clients = await this.clientRepository.findWithIncompleteContractsStartingWithinDays(
                    branchid,
                    FILTER_DAYS_THRESHOLD
                );
                break;
            case 'no-contract':
                // Exactly the dashboard's contractsNotSent / the list's 발송 필요 badge.
                clients = await this.clientRepository.findWithoutContractSentStartingWithinDays(
                    branchid,
                    await this.holidayCalendar.forBranch(branchid),
                );
                break;
            default:
                this.logger.warn(`Unknown filter: ${filter}`);
                clients = [];
        }

        return this.attachEmployeesToClients(clients, branchid, { now });
    }

    private async loadClientServiceRecordStatus(clientIds: number[]) {
        const cases = await this.prismaService.service_record_case.findMany({
            where: { clientId: { in: clientIds }, status: { in: [...IMMUTABLE_FINALIZATION_STATUSES] } },
            select: { clientId: true, status: true },
        });
        const clientIdsWithCaseStatus = (...statuses: string[]) => new Set(cases
            .filter(record => statuses.length === 0 || statuses.includes(record.status))
            .map(record => record.clientId));
        return {
            periodLockedClientIds: clientIdsWithCaseStatus(SERVICE_RECORD_CASE_STATUS.FINALIZING),
            finalizedClientIds: clientIdsWithCaseStatus(),
            completedClientIds: clientIdsWithCaseStatus(
                SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED, SERVICE_RECORD_CASE_STATUS.COMPLETED,
            ),
        };
    }

    /**
     * Helper method to attach employee info to clients and compute service status
     * Implements lazy update: computes status on access and updates DB if changed
     */
    private async attachEmployeesToClients(
        clients: ClientEntity[],
        branchid: string,
        context: { now?: Date; recordCompletion?: ReadonlyMap<number, ClientRecordCompletion> } = {},
    ): Promise<ClientWithEmployees[]> {
        if (clients.length === 0) return [];

        const now = context.now ?? new Date();
        const clientIds = clients.map(c => c.id);

        // Get all active schedules for these clients with employee info
        const schedules = await this.prismaService.employee_schedule.findMany({
            where: {
                clientId: { in: clientIds },
                branchId: branchid,
                replaced: false,
            },
            include: {
                // Tenant isolation checks the branchId of each nested employee.
                primaryEmployee: { select: { id: true, name: true, phone: true, branchId: true } },
                secondaryEmployee: { select: { id: true, name: true, phone: true, branchId: true } },
            },
        });

        // Create a map of clientId to schedule
        const scheduleMap = new Map(schedules.map(s => [s.clientId, s]));
        const schedulesById = new Map(schedules.map(s => [s.id, s]));
        const allocations = await loadClientAllocations(this.prismaService, branchid, clientIds);

        const { periodLockedClientIds, finalizedClientIds, completedClientIds } =
            await this.loadClientServiceRecordStatus(clientIds);

        // 현재 페이지 고객의 계약 문서만 한 번에 조회하고, 고객별 최신 상태를 사용한다.
        const latestContractMap = await this.findLatestContractByClientId(clientIds);
        const contractInfoMismatchClientIds = await this.clientNoteService
            ?.findContractInfoMismatchClientIds(this.prismaService, latestContractMap)
            ?? new Set<number>();

        // Display-only: the cached branch calendar is enough for badges and period warnings.
        const calendar = await this.holidayCalendar.forBranch(branchid);
        const periodMismatchClientIds = await this.loadServicePeriodMismatchClientIds(clients, clientIds, branchid, calendar);
        const recordCompletion = context.recordCompletion
            ?? await loadClientRecordCompletion(this.prismaService, branchid, clientIds);

        // Compute and update service status for each client (lazy update strategy)
        const clientsNeedingUpdate: {
            id: number;
            expectedServiceStatus: string | null;
            newStatus: ServiceStatusType;
        }[] = [];

        const result = clients.map(client => {
            const allocation = allocations.get(client.id);
            const projectedScheduleId = allocation?.employeeSchedules[0]?.id;
            const schedule = projectedScheduleId === undefined
                ? scheduleMap.get(client.id) : schedulesById.get(projectedScheduleId);

            const serviceState = resolveClientServiceState(
                { serviceStatus: client.serviceStatus, startDate: client.startDate, endDate: client.endDate, bookingConfirmedAt: client.bookingConfirmedAt },
                recordCompletion.get(client.id) ?? "none",
                now,
            );
            const computedStatus = serviceState.status;

            // Track clients that need status update in DB
            if (isAutomaticServiceStatusTransitionAllowed(client.serviceStatus, computedStatus)) {
                clientsNeedingUpdate.push({
                    id: client.id,
                    expectedServiceStatus: client.serviceStatus,
                    newStatus: computedStatus,
                });
            }
            const latestContract = latestContractMap.get(client.id);
            // Purge-requested wins ("deleted"); else a voided newest contract is "voided" whatever its
            // eformsign code says (the code keeps moving after a void); else the code decides.
            const documentStatus = latestContract?.permanentPurgeRequestedAt != null
                ? "deleted"
                : isVoidedContractSignal(latestContract)
                    ? "voided"
                    : this.mapStatusTypeToDocumentStatus(latestContract?.statusType, latestContract?.stepType);
            const hasActiveContractDocument = ACTIVE_DOCUMENT_STATUSES.has(documentStatus);
            const contractSignals = {
                clientId: client.id,
                serviceStatus: computedStatus,
                startDate: client.startDate,
                endDate: client.endDate,
                hasActiveContractDocument,
                now,
            };
            const badges = this.buildClientBadges({
                contractInfoMismatch: contractInfoMismatchClientIds.has(client.id),
                contractActionRequired: this.computeContractActionRequired(contractSignals, calendar),
                contractRevokeRequested: documentStatus === "revoke_requested",
                serviceStatus: computedStatus,
                serviceRecordOverdue: serviceState.serviceRecordOverdue,
                breastPump: client.breastPump,
                careCenter: client.careCenter,
            });
            const actionRequired = this.computeActionRequired(contractSignals, calendar);

                return {
                    id: client.id,
                    name: client.name,
                    createdAt: client.createdAt,
                    address: client.address,
                    phone: client.phone,
                    type: client.type,
                    duration: client.duration,
                    fullPrice: client.fullPrice,
                    grant: client.grant,
                    actualPrice: client.actualPrice,
                    originalDuration: client.originalDuration,
                    originalFullPrice: client.originalFullPrice,
                    originalGrant: client.originalGrant,
                    originalActualPrice: client.originalActualPrice,
                    copaymentReceivedDate: client.copaymentReceivedDate,
                    startDate: client.startDate,
                    endDate: client.endDate,
                    careCenter: client.careCenter,
                    voucherClient: client.voucherClient,
                    birthday: client.birthday,
                    dueDate: client.dueDate,
                    birthDate: client.birthDate,
                    serviceStatus: computedStatus, // Return computed status, not stored one
                    bookingConfirmedAt: client.bookingConfirmedAt?.toISOString() ?? null,
                    breastPump: client.breastPump,
                    allowSaturdayService: client.allowSaturdayService,
                    allowSundayService: client.allowSundayService,
                    allowHolidayService: client.allowHolidayService,
                    eDocId: client.eDocId,
                    areaId: client.areaId,
                    smsAutomationEnabled: client.smsAutomationEnabled,
                    hasSigned: latestContract?.permanentPurgeRequestedAt == null
                        && !isVoidedContractSignal(latestContract)
                        && hasCustomerSigned(latestContract),
                    documentStatus,
                    latestContractDocumentId: latestContract?.documentId ?? null,
                    badges,
                    actionRequired,
                    serviceRecordPeriodLocked: periodLockedClientIds.has(client.id),
                    serviceRecordFinalized: finalizedClientIds.has(client.id),
                    serviceRecordCompleted: completedClientIds.has(client.id),
                    servicePeriodMismatch: periodMismatchClientIds.has(client.id),
                    serviceRecordOverdue: serviceState.serviceRecordOverdue,
                    ...(allocation ? allocationProjection(allocation) : {}),
                    primaryEmployee: schedule?.primaryEmployee
                        ? {
                            id: schedule.primaryEmployee.id,
                            name: schedule.primaryEmployee.name,
                            phone: schedule.primaryEmployee.phone ?? null,
                        }
                        : null,
                    secondaryEmployee: schedule?.secondaryEmployee
                        ? {
                            id: schedule.secondaryEmployee.id,
                            name: schedule.secondaryEmployee.name,
                            phone: schedule.secondaryEmployee.phone ?? null,
                        }
                        : null,
                };
            });

        // Batch update clients whose status changed (non-blocking)
        if (clientsNeedingUpdate.length > 0) {
            this.updateServiceStatusesInBackground(branchid, clientsNeedingUpdate);
        }

        return result;
    }

    private async loadServicePeriodMismatchClientIds(
        clients: ClientEntity[],
        clientIds: number[],
        branchid: string,
        calendar: KrBusinessDayCalendar,
    ): Promise<Set<number>> {
        const cases = await this.prismaService.service_record_case.findMany({
            where: {
                branchId: branchid,
                clientId: { in: clientIds },
                status: { notIn: [...IMMUTABLE_FINALIZATION_STATUSES] },
                startDate: { not: null },
                endDate: { not: null },
            },
            select: {
                id: true,
                clientId: true,
                babyId: true,
                status: true,
                startDate: true,
                endDate: true,
                requiredSessionCount: true,
                currentRevisionId: true,
                currentUsableRevisionId: true,
                currentUsableDocumentVersion: true,
                plannedSessions: true,
                baby: { select: { active: true } },
            },
        });
        const openCases = cases.flatMap((record) => {
            const { clientId, startDate, endDate } = record;
            if (clientId === null || startDate === null || endDate === null) return [];
            if (record.babyId !== null && record.baby?.active === false) return [];
            return [{ record, clientId, startDate, endDate }];
        });
        const mismatched = new Set<number>();
        if (openCases.length === 0) return mismatched;

        // The service dates are UTC-midnight @db.Date values. Fetch only the
        // two seven-day windows the shared keep predicate can accept.
        const days = await this.prismaService.service_record_day.findMany({
            where: {
                branchId: branchid,
                locked: true,
                periodMismatchKeptAt: null,
                OR: openCases.map(({ record, startDate, endDate }) => ({
                    serviceRecordCaseId: record.id,
                    serviceDate: {
                        gte: new Date(offsetServiceRecordDate(startDate, -7)),
                        lte: new Date(offsetServiceRecordDate(endDate, 7)),
                    },
                    NOT: [{ serviceDate: { gte: startDate, lte: endDate } }],
                })),
            },
            select: {
                serviceRecordCaseId: true,
                locked: true,
                caseSessionIndex: true,
                sessionIndex: true,
                serviceDate: true,
                periodMismatchKeptAt: true,
            },
        });

        const daysByCaseId = new Map<string, typeof days>();
        for (const day of days) {
            if (day.serviceRecordCaseId === null) continue;
            const caseDays = daysByCaseId.get(day.serviceRecordCaseId);
            if (caseDays) caseDays.push(day);
            else daysByCaseId.set(day.serviceRecordCaseId, [day]);
        }
        const clientsById = new Map(clients.map((client) => [client.id, client]));
        for (const { record, clientId, startDate, endDate } of openCases) {
            const caseDays = daysByCaseId.get(record.id);
            if (!caseDays || mismatched.has(clientId)) continue;
            const total = servicePeriodSessionCount(
                startDate, endDate, record.requiredSessionCount,
                withClientServiceDays(calendar, clientsById.get(clientId)),
                hasAuthoritativeServiceRecordCount(record),
            );
            if (caseDays.some((day) => day.periodMismatchKeptAt == null && isOutOfPeriodDay(day, record, total))) {
                mismatched.add(clientId);
            }
        }
        return mismatched;
    }

    /**
     * Background update of service statuses (fire-and-forget)
     * Does not block the main response
     */
    private updateServiceStatusesInBackground(
        branchid: string,
        updates: {
            id: number;
            expectedServiceStatus: string | null;
            newStatus: ServiceStatusType;
        }[],
    ): void {
        // Use Promise.allSettled to handle each update independently
        Promise.allSettled(
            updates.map(async ({ id, expectedServiceStatus, newStatus }) => {
                try {
                    const result = await this.clientRepository.updateServiceStatusIfCurrent(
                        branchid,
                        id,
                        expectedServiceStatus,
                        newStatus,
                    );
                    if (result === "updated") {
                        this.logger.debug(`Updated client ${id} service status to ${newStatus}`);
                        await this.triggerService?.wakeReceiptRecovery?.(branchid, id).catch(() => {
                            this.logger.warn(`Receipt recovery wake will be retried for client ${id}`);
                        });
                    } else {
                        this.logger.debug(`Skipped stale client ${id} service status update`);
                    }
                } catch (error) {
                    this.logger.warn(`Failed to update client ${id} service status: ${error}`);
                }
            })
        ).catch(error => {
            this.logger.error(`Error in background status updates: ${error}`);
        });
    }

    /**
     * Keep client-name assignment refreshes durable when the immediate rebuild
     * cannot complete. The intent writer owns branch/schedule deduplication;
     * this helper only selects the active schedules in the caller's branch and
     * persists their existing schedule intents in one transaction.
     */
    private async persistEmployeeAssignmentRefreshIntents(
        branchId: string,
        clientId: number,
    ): Promise<void> {
        try {
            const activeSchedules = await this.prismaService.employee_schedule.findMany({
                where: { branchId, clientId, replaced: false },
                select: { id: true },
                orderBy: { id: "asc" },
            });
            const scheduleIds = [...new Set(activeSchedules.map(({ id }) => id))]
                .sort((left, right) => left - right);
            if (scheduleIds.length === 0) return;

            const intentAt = new Date();
            await this.prismaService.$transaction(async (transaction) => {
                for (const scheduleId of scheduleIds) {
                    await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                        branchId,
                        clientId,
                        scheduleId,
                        includePast: true,
                        intentAt,
                        replaceExisting: true,
                    });
                }
            });
        } catch (error) {
            this.logger.error(
                `Failed to persist employee assignment refresh retries for client ${clientId}: ` +
                `${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    private mapStatusTypeToDocumentStatus(
        statusType: string | undefined,
        stepType: string | null | undefined,
    ): DocumentStatusType {
        const normalized = resolveReviewStageStatusCode(statusType, stepType);
        if (normalized === "000") return null;

        if (COMPLETED_DOCUMENT_STATUS_TYPES.has(normalized)) return "completed";
        if (isRevokeRequestedStatus(normalized)) return "revoke_requested";
        if (REJECTED_DOCUMENT_STATUS_TYPES.has(normalized)) return "rejected";
        if (REVOKED_DOCUMENT_STATUS_TYPES.has(normalized)) return "revoked";
        if (DELETED_DOCUMENT_STATUS_TYPES.has(normalized)) return "deleted";
        if (OPENED_DOCUMENT_STATUS_TYPES.has(normalized)) return "opened";
        if (CREATED_DOCUMENT_STATUS_TYPES.has(normalized)) return "created";
        if (REQUESTED_DOCUMENT_STATUS_TYPES.has(normalized)) return "requested";
        return null;
    }

    async update(branchid: string, id: number, params: ClientAllocationInput & {
        name?: string;
        primaryEmployeeId?: number;
        secondaryEmployeeId?: number | null;
        address?: string | null;
        phone?: string | null;
        type?: string | null;
        duration?: number | null;
        allowBusinessDayMismatch?: boolean;
        startDateChangeMode?: StartDateChangeMode;
        actorUserId?: string | null;
        fullPrice?: string | null;
        grant?: string | null;
        actualPrice?: string | null;
        startDate?: string | null;
        endDate?: string | null;
        copaymentReceivedDate?: string | null;
        careCenter?: boolean | null;
        voucherClient?: boolean;
        birthday?: string | null;
        dueDate?: string | null;
        birthDate?: string | null;
        serviceStatus?: string | null;
        confirmTermination?: boolean;
        breastPump?: boolean;
        allowSaturdayService?: boolean;
        allowSundayService?: boolean;
        allowHolidayService?: boolean;
        eDocId?: string | null;
        areaId?: string | null;
        smsAutomationEnabled?: boolean;
        /**
         * Optimistic guard for callers that compute a change from a snapshot
         * (the holiday review fix). When supplied, the locked client row's end
         * date (`YYYY-MM-DD`, or null) must still equal it; otherwise the write
         * is rejected with 409 SERVICE_RECORD_WRITE_TARGET_CHANGED. Not a field
         * to update.
         */
        expectedEndDate?: string | null;
        endDateChange?: ClientEndDateChangeDecision;
        requireEndDateDecision?: boolean;
        /**
         * Companion of `expectedEndDate` for a date computed on the client's own
         * service days: the locked client row's Saturday / Sunday / holiday flags
         * must still equal these (a null flag counts as off); otherwise the write
         * is rejected with 409 SERVICE_RECORD_WRITE_TARGET_CHANGED. Not a field to update.
         */
        expectedServiceDays?: {
            allowSaturdayService: boolean;
            allowSundayService: boolean;
            allowHolidayService: boolean;
        };
    }, beforeWrite?: (transaction: Prisma.TransactionClient) => Promise<void>,
    legacyRecordBinding?: { selection: LegacyRecordBinding; actor: ServiceRecordAdminActor }): Promise<ClientEntity & {
        serviceRecordFinalized: boolean;
        serviceRecordCompleted: boolean;
        termination?: ClientTerminationPreview;
    }> {
        const terminationRequested = params.serviceStatus === SERVICE_STATUS.TERMINATED;
        // Classify a press before validating ordinary edit fields.
        const terminationClient = terminationRequested ? await this.findClientByIdUsecase.execute(branchid, id) : null;
        if (terminationClient && terminationClient.serviceStatus !== SERVICE_STATUS.TERMINATED) {
            if (params.confirmTermination !== true) {
                throw codeOnlyProblemException("REQUEST_CONFLICT", { reason: "termination_requires_confirmation" });
            }
            const hasOtherEdits = legacyRecordBinding !== undefined || Object.entries(params).some(
                ([field, value]) => value !== undefined && !TERMINATION_UPDATE_OPTION_FIELDS.has(field),
            );
            if (hasOtherEdits) {
                throw codeOnlyProblemException("REQUEST_CONFLICT", { reason: "termination_with_other_edits" });
            }
            // End-date, service-day and allocation guards are accepted without
            // checking them here because the press changes no period, count or allocation.
            return this.terminateService(branchid, id, undefined, params.actorUserId);
        }

        // Keep invalid phone input from reaching lifecycle/provider work or a
        // transaction that could partially mutate schedule state.
        assertClientPhoneInput(params.phone);
        const configured = hasAllocationInput(params);
        if (legacyRecordBinding && (!configured || beforeWrite || !this.serviceRecordLifecycleService
            || !this.messageAutomationBranchLockService)) legacyRecordBindingConflict("allocation");
        if (configured && params.voucherClient === false) allocationConflict("/voucherClient");
        assertAllocationStaffInput(params);
        // Get existing client
        const existingClient = terminationRequested ? terminationClient : await this.findClientByIdUsecase.execute(branchid, id);
        if (!existingClient) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }

        for (const field of [
            "name",
            "voucherClient",
            "breastPump",
            "allowSaturdayService",
            "allowSundayService",
            "allowHolidayService",
        ] as const) {
            if (Object.prototype.hasOwnProperty.call(params, field) && params[field] === null) {
                throw new BadRequestException(clientProblemBody("VALIDATION_FAILED", {
                    pointer: `/${field}`,
                    code: "REQUIRED",
                    detail: `${field} 항목은 비울 수 없습니다.`,
                    location: "body",
                }));
            }
        }

        const decided = params.endDateChange !== undefined;
        const requestedUpdates = Object.entries(params).filter(
            ([field, value]) => field !== "expectedEndDate" && field !== "expectedServiceDays"
                && field !== "endDateChange" && field !== "requireEndDateDecision"
                && field !== "confirmTermination"
                && !(decided && field === "actorUserId") && value !== undefined,
        );
        if (requestedUpdates.length === 0) {
            const existingPhone = normalizePhone(existingClient.phone);
            if (existingPhone) {
                await this.linkContractDocumentsByPhone(branchid, existingClient, existingPhone);
            }
            return this.attachUpdatedClient(branchid, existingClient);
        }
        if (decided && !this.serviceRecordEndDateChangeService) {
            throw new InternalServerErrorException(uncertainProblemBody("INTERNAL_ERROR"));
        }

        const copaymentDate = params.copaymentReceivedDate;
        const copaymentReceivedDate = typeof copaymentDate === "string"
            ? new Date(`${copaymentDate}T00:00:00Z`)
            : copaymentDate;
        const copaymentDateOnly = copaymentDate !== undefined && !decided && !legacyRecordBinding
            && requestedUpdates.every(([field]) => field === "copaymentReceivedDate" || field === "actorUserId");

        const hasPricingUpdate = params.voucherClient !== undefined
            || params.type !== undefined
            || params.duration !== undefined
            || params.fullPrice !== undefined
            || params.grant !== undefined
            || params.actualPrice !== undefined;
        const normalizedPricing = hasPricingUpdate
            ? normalizeClientPricing({
                voucherClient: params.voucherClient ?? existingClient.voucherClient,
                type: params.type === undefined ? existingClient.type : params.type,
                fullPrice: params.fullPrice === undefined ? existingClient.fullPrice : params.fullPrice,
                grant: params.grant === undefined ? existingClient.grant : params.grant,
                actualPrice: params.actualPrice === undefined ? existingClient.actualPrice : params.actualPrice,
            })
            : null;
        assertAllowedServiceStatus(params.serviceStatus);
        await assertAllowedClientArea(this.prismaService, branchid, params.areaId);
        const requestedStartDate = params.startDate === undefined ? undefined : parseClientDate(params.startDate, "startDate");
        const requestedEndDate = params.endDate === undefined ? undefined : parseClientDate(params.endDate, "endDate");
        // Parsed the same way as the service period above and as create() does,
        // rather than with a raw `new Date`: that reads "2026-08" as 1 August
        // and hands anything it cannot parse to Prisma as an Invalid Date. Both
        // become a 400 here instead, and before the transaction opens.
        const dueDateUpdate = params.dueDate === undefined ? undefined : parseClientDate(params.dueDate, "dueDate");
        const birthDateUpdate = params.birthDate === undefined ? undefined : parseClientDate(params.birthDate, "birthDate");
        const { existingClient: clientWithPhone } = await findClientByNormalizedPhone(
            this.clientRepository,
            branchid,
            params.phone,
        );
        if (clientWithPhone && clientWithPhone.id !== id) {
            throw new ConflictException(clientProblemBody("CLIENT_PHONE_ALREADY_REGISTERED", {
                pointer: "/phone",
                code: "INVALID_VALUE",
                detail: "같은 전화번호의 고객이 이미 등록되어 있습니다.",
                location: "body",
            }));
        }

        // Keep the display value untouched while persisting the canonical
        // identity key used by branch-scoped uniqueness and lookups.
        const normalizedPhoneUpdate = params.phone === undefined
            ? undefined
            : normalizePhone(params.phone);

        const requested = {
            startDate: requestedStartDate,
            endDate: requestedEndDate,
            duration: params.duration,
            allowSaturdayService: params.allowSaturdayService,
            allowSundayService: params.allowSundayService,
            allowHolidayService: params.allowHolidayService,
            startDateChangeMode: params.startDateChangeMode,
            hasAllocationInput: configured,
        };
        const decisionCandidate = params.requireEndDateDecision === true && !decided
            && isEndDateOnlyChange({
                currentClient: existingClient, requested,
            });
        let preflightPeriodError: BadRequestException | undefined;
        const checkPreflightPeriod = <T>(check: () => T): T | undefined => {
            try {
                return check();
            } catch (error) {
                if (!decisionCandidate || !(error instanceof BadRequestException)) throw error;
                preflightPeriodError = error;
                return undefined;
            }
        };
        const mergedServicePeriod = copaymentDateOnly ? undefined : checkPreflightPeriod(() => mergeAndValidateClientServicePeriod(
            existingClient, decided ? {} : { startDate: requestedStartDate, endDate: requestedEndDate },
        ));
        // Load the branch calendar before the lock, including when the period
        // check failed but the locked classifier still needs to run.
        const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
        if (mergedServicePeriod) {
            checkPreflightPeriod(() => {
                const hasDateUpdate = params.startDate !== undefined || params.endDate !== undefined;
                // Duration uses the patched service days; lifecycle calls reuse the plain branch calendar.
                const derivedDuration = deriveClientDuration(
                    mergedServicePeriod.startDate,
                    mergedServicePeriod.endDate,
                    calendar.withServiceDays(mergeServiceDayPolicy(existingClient, params)),
                );
                assertClientDurationMatchesDates(params.duration, derivedDuration, params.allowBusinessDayMismatch || decided);
                if (hasDateUpdate && params.duration === null && derivedDuration !== null) {
                    throw new BadRequestException(clientProblemBody("CLIENT_DURATION_OUT_OF_RANGE", {
                        pointer: "/duration",
                        code: "OUT_OF_RANGE",
                        detail: clientDurationOutOfRangeMessage(derivedDuration),
                        location: "body",
                    }));
                }
                if (hasDateUpdate && derivedDuration === null && params.duration !== undefined && params.duration !== null) {
                    throw new BadRequestException(clientProblemBody("CLIENT_DURATION_NEEDS_SERVICE_PERIOD", {
                        pointer: "/duration",
                        code: "REQUIRED",
                        detail: CLIENT_DURATION_NEEDS_SERVICE_PERIOD_MESSAGE,
                        location: "body",
                    }));
                }
            });
        }
        // duration is the contracted session count and is authoritative once
        // set: a supplied value always wins and is never overwritten by the
        // date-derived count. When the caller omits duration it is left
        // untouched (undefined => no column update), except to fill a null
        // duration once the service period becomes complete, so a client
        // created without dates still ends up with a persisted count.
        // Check if employee assignment is being changed
        const employeeChanged = params.primaryEmployeeId !== undefined || params.secondaryEmployeeId !== undefined;
        const clientNameSupplied = params.name !== undefined;

        let createdScheduleId: number | null = null;
        let createdWhilePreBooking = false;
        let replacedScheduleId: number | null = null;
        // Status inputs of the locked row the write is based on, kept to tell
        // after commit whether this save took the client out of 예약 전.
        let priorStatusInputs: {
            serviceStatus: string | null;
            bookingConfirmedAt: Date | null;
            startDate: Date | null;
            endDate: Date | null;
        } | null = null;
        const ordinaryMutationId = randomUUID();
        let assignmentIntentAt: Date | undefined;
        let identicalAllocationRetry = false;
        let configuredPreBooking = false;
        let clientLatched = false;

        const writeTransaction = async (transaction: Prisma.TransactionClient): Promise<void> => {
            if (params.eDocId !== undefined) await this.lockPointerWriteClients(transaction, branchid, id, [], [], params.eDocId);
            // Internal callers can claim their source decision atomically with a valid write.
            if (!preflightPeriodError) await beforeWrite?.(transaction);
            // Always serialize client-owned service-record state before any
            // update write. The policy rereads historical schedules after the
            // client lock and locks their complete employee union, plus any
            // newly requested providers, so nested lifecycle reconciliation
            // cannot expand the lock set after the case lock.
            await lockServiceRecordWriteSet(transaction, {
                branchId: branchid,
                clientId: id,
                employeeIds: configured && Array.isArray(params.providers)
                    ? params.providers.flatMap((row) => Number.isSafeInteger(row?.employeeId) ? [row.employeeId] : [])
                    : employeeChanged ? [params.primaryEmployeeId, params.secondaryEmployeeId] : [],
            });

            const completeWriteSurface = typeof transaction.$queryRaw === "function"
                && typeof transaction.employee_schedule?.findMany === "function"
                && typeof transaction.service_record_case?.findUnique === "function";
            const lockedClient = typeof transaction.client.findUnique === "function"
                ? await transaction.client.findUnique({
                    where: { id },
                    select: {
                        id: true,
                        branchId: true,
                        name: true,
                        address: true,
                        phone: true,
                        type: true,
                        duration: true,
                        originalDuration: true,
                        fullPrice: true,
                        grant: true,
                        actualPrice: true,
                        startDate: true,
                        endDate: true,
                        copaymentReceivedDate: true,
                        careCenter: true,
                        voucherClient: true,
                        fetalConfirmation: true,
                        deletedAt: true,
                        smsAutomationEnabled: true,
                        birthday: true,
                        dueDate: true,
                        birthDate: true,
                        serviceStatus: true,
                        bookingConfirmedAt: true,
                        breastPump: true,
                        allowSaturdayService: true,
                        allowSundayService: true,
                        allowHolidayService: true,
                        eDocId: true,
                        areaId: true,
                    },
                })
                : null;
            if (
                completeWriteSurface
                && (!lockedClient || lockedClient.deletedAt || (
                    lockedClient.branchId !== null
                    && lockedClient.branchId !== branchid
                ))
            ) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            // Narrow unit doubles do not expose the complete service-record
            // delegates. Production always takes the locked reread above;
            // retaining the preflight entity here keeps those doubles focused
            // on the client repository seam.
            const currentClient = lockedClient ?? existingClient;
            priorStatusInputs = {
                serviceStatus: currentClient.serviceStatus ?? null,
                bookingConfirmedAt: currentClient.bookingConfirmedAt,
                startDate: currentClient.startDate ?? null,
                endDate: currentClient.endDate ?? null,
            };
            if (
                params.expectedEndDate !== undefined
                && (currentClient.endDate?.toISOString().slice(0, 10) ?? null) !== params.expectedEndDate
            ) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            if (
                params.expectedServiceDays !== undefined
                && (
                    (currentClient.allowSaturdayService ?? false) !== params.expectedServiceDays.allowSaturdayService
                    || (currentClient.allowSundayService ?? false) !== params.expectedServiceDays.allowSundayService
                    || (currentClient.allowHolidayService ?? false) !== params.expectedServiceDays.allowHolidayService
                )
            ) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            const scope = { branchId: branchid, clientId: id };
            const clientUpdateData: Prisma.clientUncheckedUpdateManyInput = { copaymentReceivedDate };
            const writeClientFields = async () => {
                // A staff-only edit may create a successor without changing
                // any scalar client field. Prisma reports zero for empty data.
                if (!Object.values(clientUpdateData).some((value) => value !== undefined)) return;
                const result = await transaction.client.updateMany({
                    where: { id, branchId: branchid },
                    data: clientUpdateData,
                });
                if (result.count === 0) {
                    throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
                }
            };
            // 수령일만 수정할 때는 서비스 기간·기록을 다시 계산하지 않는다.
            if (copaymentDateOnly) {
                await writeClientFields();
                return;
            }
            const endDateChangeInput = {
                ...scope,
                currentClient,
                requested,
                calendar,
            };
            if (params.requireEndDateDecision === true && params.endDateChange === undefined) {
                if (!this.serviceRecordEndDateChangeService) {
                    throw new InternalServerErrorException(uncertainProblemBody("INTERNAL_ERROR"));
                }
                if (await this.serviceRecordEndDateChangeService.requiresDecisionInTransaction(transaction, endDateChangeInput)) {
                    throw new ConflictException(codeOnlyProblemBody("CLIENT_END_DATE_CHANGE_DECISION_REQUIRED"));
                }
            }
            if (preflightPeriodError) throw preflightPeriodError;
            // A decided save has already checked the optional provider before opening the transaction.
            const resolved = params.endDateChange === undefined ? null
                : await this.serviceRecordEndDateChangeService!.resolveInTransaction(transaction, {
                    ...endDateChangeInput, decision: params.endDateChange,
                });
            if ((currentClient.originalDuration != null || resolved?.kind === "TRIM") && changedSessionCutFields(currentClient, {
                duration: params.duration !== undefined ? params.duration : currentClient.duration,
                voucherClient: params.voucherClient !== undefined ? params.voucherClient : currentClient.voucherClient,
                type: params.type !== undefined ? params.type : currentClient.type,
                fullPrice: params.fullPrice !== undefined ? params.fullPrice : currentClient.fullPrice,
                grant: params.grant !== undefined ? params.grant : currentClient.grant,
                actualPrice: params.actualPrice !== undefined ? params.actualPrice : currentClient.actualPrice,
            }).length > 0) {
                throw new ConflictException(codeOnlyProblemBody("CLIENT_SESSION_CUT_FIELDS_LOCKED"));
            }
            const beforeCounts = await readClientCaseSessionCounts(transaction, scope);
            const endDateOnly = resolved != null && resolved.kind !== "SLIDE";
            const startDateUpdate = endDateOnly ? undefined : resolved?.startDate ?? requestedStartDate;
            const endDateUpdate = requestedEndDate;
            const lockedMergedServicePeriod = mergeAndValidateClientServicePeriod(currentClient, {
                startDate: startDateUpdate,
                endDate: endDateUpdate,
            });
            // Rule 고객-04: a save cannot move the client into or out of 예약 전;
            // judged on the locked row with the dates as they will be after this
            // save. Throws (nothing is written yet) or yields what to store.
            const validatedServiceStatus = resolveSavedServiceStatus({
                currentServiceStatus: currentClient.serviceStatus ?? null,
                bookingConfirmedAt: currentClient.bookingConfirmedAt ?? null,
                startDate: lockedMergedServicePeriod.startDate,
                endDate: lockedMergedServicePeriod.endDate,
                suppliedServiceStatus: params.serviceStatus,
            });
            const lockedHasDateUpdate = params.startDate !== undefined || params.endDate !== undefined;
            const savedServiceStatus = lockedHasDateUpdate || validatedServiceStatus !== undefined
                ? await loadClientServiceStatus(transaction, branchid, id, {
                    ...lockedMergedServicePeriod,
                    serviceStatus: validatedServiceStatus ?? currentClient.serviceStatus ?? null,
                    bookingConfirmedAt: currentClient.bookingConfirmedAt,
                })
                : undefined;
            if (currentClient.serviceStatus !== SERVICE_STATUS.TERMINATED && savedServiceStatus === SERVICE_STATUS.TERMINATED) {
                throw codeOnlyProblemException("REQUEST_CONFLICT", { reason: "termination_requires_confirmation" });
            }
            const lockedDerivedDuration = deriveClientDuration(
                lockedMergedServicePeriod.startDate,
                lockedMergedServicePeriod.endDate,
                calendar.withServiceDays(mergeServiceDayPolicy(currentClient, params)),
            );
            assertClientDurationMatchesDates(
                params.duration,
                lockedDerivedDuration,
                params.allowBusinessDayMismatch || resolved != null,
            );
            if (lockedHasDateUpdate && params.duration === null && lockedDerivedDuration !== null) {
                throw new BadRequestException(clientProblemBody("CLIENT_DURATION_OUT_OF_RANGE", {
                    pointer: "/duration",
                    code: "OUT_OF_RANGE",
                    detail: clientDurationOutOfRangeMessage(lockedDerivedDuration),
                    location: "body",
                }));
            }
            if (
                lockedHasDateUpdate
                && lockedDerivedDuration === null
                && params.duration !== undefined
                && params.duration !== null
            ) {
                throw new BadRequestException(clientProblemBody("CLIENT_DURATION_NEEDS_SERVICE_PERIOD", {
                    pointer: "/duration",
                    code: "REQUIRED",
                    detail: CLIENT_DURATION_NEEDS_SERVICE_PERIOD_MESSAGE,
                    location: "body",
                }));
            }
            const duration = params.duration !== undefined
                ? params.duration
                : currentClient.duration === null && lockedDerivedDuration !== null
                    ? lockedDerivedDuration
                    : undefined;
            if (legacyRecordBinding) {
                const completion = (await loadClientRecordCompletion(transaction, branchid, [currentClient.id])).get(currentClient.id) ?? "none";
                const serviceState = resolveClientServiceState(currentClient, completion);
                if (
                    lockedClient?.branchId !== branchid
                    || (serviceState.status !== SERVICE_STATUS.ACTIVE && !serviceState.serviceRecordOverdue)
                    || (savedServiceStatus !== undefined && savedServiceStatus !== currentClient.serviceStatus)
                    || (startDateUpdate !== undefined && startDateUpdate?.getTime() !== currentClient.startDate?.getTime())
                    || (endDateUpdate !== undefined && endDateUpdate?.getTime() !== currentClient.endDate?.getTime())
                    || (duration !== undefined && duration !== currentClient.duration)
                    || (["allowSaturdayService", "allowSundayService", "allowHolidayService"] as const).some(
                        field => params[field] !== undefined && params[field] !== (currentClient[field] ?? false))
                ) legacyRecordBindingConflict("schedule");
            }
            const startDateChangeDecision = resolved?.kind === "SLIDE"
                ? resolved.startDateChangeDecision
                : await this.serviceRecordLifecycleService?.validatePeriodChange({
                    branchId: branchid,
                    clientId: id,
                    startDate: startDateUpdate,
                    endDate: endDateUpdate,
                    duration: requestedClientDurationChange(currentClient.duration, params.duration),
                    startDateChangeMode: params.startDateChangeMode,
                }, transaction);
            if (startDateChangeDecision && !this.serviceRecordStartDateChangeService) {
                throw new InternalServerErrorException(uncertainProblemBody("INTERNAL_ERROR"));
            }
            const lockedPricing = hasPricingUpdate
                ? normalizeClientPricing({
                    voucherClient: params.voucherClient ?? currentClient.voucherClient,
                    type: params.type === undefined ? currentClient.type : params.type,
                    fullPrice: params.fullPrice === undefined ? currentClient.fullPrice : params.fullPrice,
                    grant: params.grant === undefined ? currentClient.grant : params.grant,
                    actualPrice: params.actualPrice === undefined ? currentClient.actualPrice : params.actualPrice,
                })
                : normalizedPricing;
            const startDate = lockedMergedServicePeriod.startDate ?? new Date();
            const endDate = lockedMergedServicePeriod.endDate
                ?? new Date(startDate.getTime() + DEFAULT_SERVICE_PERIOD_MS);

            const legacyAllocationWrite = employeeChanged || params.type !== undefined || params.voucherClient !== undefined;
            const snapshot = configured || (
                lockedClient?.fetalConfirmation === "CONFIRMED" && (legacyAllocationWrite || lockedHasDateUpdate)
            ) ? (await loadClientAllocations(transaction, branchid, [id])).get(id) : undefined;
            const voucherClient = params.voucherClient ?? currentClient.voucherClient;
            if (configured && !voucherClient) allocationConflict("/voucherClient");
            // Self-pay pricing leaves the confirmed household and its ownership in place.
            // A scalar staff edit cannot validate new ownership without the voucher rules.
            const preserveAllocation = !voucherClient && snapshot?.fetalConfirmation === "CONFIRMED";
            if (preserveAllocation && employeeChanged) {
                const schedule = snapshot.employeeSchedules[0];
                if (params.primaryEmployeeId !== undefined && params.primaryEmployeeId !== schedule?.primaryEmployeeId) {
                    allocationConflict("/primaryEmployeeId");
                }
                if (params.secondaryEmployeeId !== undefined && params.secondaryEmployeeId !== (schedule?.secondaryEmployeeId ?? null)) {
                    allocationConflict("/secondaryEmployeeId");
                }
            }
            const allocation = configured
                ? await planClientAllocation(transaction, params, {
                    voucherClient,
                    type: lockedPricing ? lockedPricing.type : currentClient.type,
                }, snapshot)
                : legacyAllocationWrite && !preserveAllocation
                    ? await planLegacyClientAllocation(transaction, snapshot, params, true) : null;
            const currentSchedule = employeeChanged || allocation || (snapshot && lockedHasDateUpdate)
                ? await transaction.employee_schedule.findFirst({
                    where: snapshot ? clientLiveScheduleWhere(scope) : { clientId: id, branchId: branchid, replaced: false },
                    orderBy: CLIENT_LIVE_SCHEDULE_ORDER,
                })
                : null;
            let lockedBinding: AuditedLegacyRecordBinding | undefined;
            if (legacyRecordBinding) {
                const { adminAudit } = this;
                const { selection, actor } = legacyRecordBinding;
                if (!adminAudit || !actor?.userId) throw new InternalServerErrorException();
                if (!snapshot || !allocation || !currentSchedule || startDateChangeDecision
                    || allocation.providers.find(({ slot }) => slot === 0)?.employeeId !== currentSchedule.primaryEmployeeId
                    || (allocation.providers.find(({ slot }) => slot === 1)?.employeeId ?? null) !== currentSchedule.secondaryEmployeeId
                    || (startDateUpdate && startDateUpdate.getTime() !== currentSchedule.startDate.getTime())
                    || (endDateUpdate && endDateUpdate.getTime() !== currentSchedule.endDate.getTime())) {
                    legacyRecordBindingConflict("schedule");
                }
                const proof = await proveLegacyRecordBinding(transaction, scope, selection, allocation, snapshot, currentSchedule);
                lockedBinding = { ...proof, actor, audit: adminAudit };
            }
            const previousProjection = snapshot && allocationProjection(snapshot);
            const teamChanged = !!allocation && !sameProviders(allocation.providers, previousProjection?.providers ?? []);
            configuredPreBooking = (configured || lockedClient?.fetalConfirmation === "CONFIRMED") && getEffectiveClientServiceStatus(
                savedServiceStatus ?? currentClient.serviceStatus ?? null,
                lockedMergedServicePeriod.startDate,
                lockedMergedServicePeriod.endDate,
                currentClient.bookingConfirmedAt,
            ) === SERVICE_STATUS.PRE_BOOKING;
            if (allocation?.unchanged && configured && previousProjection
                && (lockedBinding || params.expectedAllocationVersion !== previousProjection.allocationVersion)) {
                // Only the allocation is versioned. Reject a retry that would
                // otherwise change the service period on a newer assignment.
                const scalarEdits = {
                    name: params.name, address: params.address, phone: params.phone,
                    areaId: params.areaId, eDocId: params.eDocId, duration: params.duration,
                    careCenter: params.careCenter, voucherClient: params.voucherClient,
                    birthday: params.birthday, dueDate: dueDateUpdate, birthDate: birthDateUpdate,
                    startDate: startDateUpdate, endDate: endDateUpdate, serviceStatus: validatedServiceStatus,
                    copaymentReceivedDate,
                    breastPump: params.breastPump, smsAutomationEnabled: params.smsAutomationEnabled,
                    allowSaturdayService: params.allowSaturdayService, allowSundayService: params.allowSundayService,
                    allowHolidayService: params.allowHolidayService,
                    fullPrice: lockedPricing?.fullPrice, grant: lockedPricing?.grant, actualPrice: lockedPricing?.actualPrice,
                } satisfies Partial<typeof currentClient>;
                for (const field of Object.keys(scalarEdits) as (keyof typeof scalarEdits)[]) {
                    const requested = scalarEdits[field];
                    if (requested === undefined) continue;
                    const stored = currentClient[field];
                    if (requested instanceof Date && stored instanceof Date && requested.getTime() === stored.getTime()) continue;
                    if (field === "copaymentReceivedDate" && typeof stored === "string" && stored === copaymentDate) continue;
                    if (requested !== stored) allocationConflict("/expectedAllocationVersion");
                }
                identicalAllocationRetry = true;
                return;
            }

            // Read the current automation source while the service-record and
            // branch locks are held. The planner is advisory for ordinary
            // writes: only a complete, available result can append an
            // ordinary successor; an unavailable read leaves the existing
            // task lineage in place and the materializer fails closed.
            const automationImpact = this.clientAutomationImpact?.planClientWriteInTransaction && this.agentAutomationRecordStore
                ? await this.clientAutomationImpact.planClientWriteInTransaction(transaction, branchid, {
                    kind: "update",
                    clientId: id,
                    values: {
                        name: params.name,
                        phone: params.phone === undefined ? undefined : normalizedPhoneUpdate,
                        type: lockedPricing?.type,
                        startDate: startDateUpdate,
                        endDate: endDateUpdate,
                        duration,
                        fullPrice: lockedPricing?.fullPrice,
                        grant: lockedPricing?.grant,
                        actualPrice: lockedPricing?.actualPrice,
                        areaId: params.areaId,
                    },
                })
                : null;

            const currentPrimary = currentSchedule?.primaryEmployeeId ?? null;
            const currentSecondary = currentSchedule?.secondaryEmployeeId ?? null;
            const primary = allocation ? allocation.providers.find(({ slot }) => slot === 0)?.employeeId ?? null
                : params.primaryEmployeeId ?? currentPrimary;
            const secondary = allocation ? allocation.providers.find(({ slot }) => slot === 1)?.employeeId ?? null
                : params.secondaryEmployeeId === undefined ? currentSecondary : params.secondaryEmployeeId;
            const handoverNeeded = primary !== currentPrimary || secondary !== currentSecondary;
            const employeeIds = allocation?.providers.map(({ employeeId }) => employeeId);
            if (handoverNeeded || teamChanged || (configured && allocation && !allocation.unchanged && primary !== null)) {
                if (startDateChangeDecision && handoverNeeded && !configured) throw manualScheduleConflict();
                if (endDateOnly && snapshot && handoverNeeded) {
                    throw new ConflictException(problemBody("REQUEST_CONFLICT", {
                        pointer: "/endDateChange",
                        code: "INVALID_VALUE",
                        detail: "종료일 변경과 제공인력 변경은 따로 저장해 주세요.",
                        location: "body",
                    }));
                }
                if (primary === null && (!configured || !configuredPreBooking)) {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: configured ? "/providers" : "/primaryEmployeeId",
                        code: "REQUIRED",
                        detail: "배정을 만들려면 주 담당 인력이 필요해요.",
                        location: "body",
                    }));
                }
                const retainedEmployeeIds = new Set((previousProjection?.providers.map(({ employeeId }) => employeeId)
                    ?? [currentPrimary, currentSecondary]).filter((employeeId): employeeId is number => employeeId !== null));
                await this.assertAllowedEmployees(branchid, primary, secondary, transaction, retainedEmployeeIds, true, employeeIds);
            }
            const handoverDay = handoverNeeded && currentSchedule ? this.kstCalendarDay(new Date()) : null;
            const handoverPeriod = (scheduleStart: Date | undefined, contractStart: Date, contractEnd: Date) => {
                const outgoingEndDate = handoverDay ? employeeScheduleReplacementEndDate(handoverDay, scheduleStart) : null;
                return {
                    outgoingEndDate,
                    ...(outgoingEndDate ? employeeScheduleHandoverPeriod({
                        replacementAt: outgoingEndDate, contractStartDate: contractStart, contractEndDate: contractEnd,
                    }) : { startDate: contractStart, endDate: contractEnd }),
                };
            };
            const validateSchedule = async (period: { startDate: Date; endDate: Date }) => {
                if (primary === null) return;
                await assertNoActiveEmployeeScheduleOverlap(transaction, {
                    ...scope, ...period, primaryEmployeeId: primary, secondaryEmployeeId: secondary,
                    replaced: false, excludeScheduleId: currentSchedule?.id,
                });
            };
            const alignConfiguredPeriod = snapshot && currentSchedule && !handoverNeeded && !startDateChangeDecision
                && lockedHasDateUpdate && lockedMergedServicePeriod.startDate && lockedMergedServicePeriod.endDate;
            const alignment = alignConfiguredPeriod ? {
                startDate: !endDateOnly && (configuredPreBooking || startDateUpdate !== undefined) ? startDate : currentSchedule.startDate,
                endDate: configuredPreBooking || endDateUpdate !== undefined ? endDate : currentSchedule.endDate,
            } : null;
            const alignSchedule = alignment && currentSchedule && (
                currentSchedule.startDate.getTime() !== alignment.startDate.getTime()
                || currentSchedule.endDate.getTime() !== alignment.endDate.getTime()
            );
            const requestedPeriod = handoverPeriod(currentSchedule?.startDate, startDate, endDate);
            if ((handoverNeeded || teamChanged || alignSchedule) && !startDateChangeDecision) {
                await validateSchedule(alignment ?? (handoverNeeded || !currentSchedule ? requestedPeriod : currentSchedule));
            }
            if (currentClient.serviceStatus === SERVICE_STATUS.TERMINATED
                && savedServiceStatus !== undefined && savedServiceStatus !== SERVICE_STATUS.TERMINATED) {
                await this.resolvePendingTerminationInTransaction(
                    transaction, scope, "reverted", { userId: params.actorUserId ?? null }, new Date(),
                );
            }
            if (alignSchedule) {
                await this.agentAutomationRecordStore?.appendScheduleWriteFence(transaction, {
                    ...scope, mutationId: ordinaryMutationId, scheduleIds: [currentSchedule.id],
                });
                await writeClientSchedulePeriod(transaction, scope, currentSchedule.id, alignment);
                if (!configuredPreBooking && !allocation) {
                    await persistReevaluationIntents(transaction, {
                        ...scope, scheduleIds: [currentSchedule.id], intentAt: new Date(),
                    });
                }
            }
            const saveStaffing = async (period: ReturnType<typeof handoverPeriod>) => {
                if (handoverNeeded && currentSchedule && period.outgoingEndDate) {
                    await this.agentAutomationRecordStore?.appendScheduleWriteFence(transaction, {
                        ...scope, mutationId: ordinaryMutationId, scheduleIds: [currentSchedule.id],
                    });
                    await transaction.employee_schedule.update({
                        where: { id: currentSchedule.id },
                        data: { replaced: true, endDate: period.outgoingEndDate },
                    });
                    replacedScheduleId = currentSchedule.id;
                }
                if (handoverNeeded && primary !== null) {
                    const schedule = await transaction.employee_schedule.create({
                        data: {
                            ...scope, primaryEmployeeId: primary, secondaryEmployeeId: secondary,
                            workAddress: params.address ?? currentClient.address ?? "",
                            startDate: period.startDate, endDate: period.endDate, replaced: false,
                        },
                    });
                    createdScheduleId = schedule.id;
                }
                if (allocation) await persistClientAllocation(
                    transaction, scope, allocation,
                    handoverNeeded ? createdScheduleId : currentSchedule?.id ?? null, currentSchedule?.id ?? null, lockedBinding,
                );
                if (createdScheduleId !== null) {
                    createdWhilePreBooking = configuredPreBooking || (await this.serviceRecordLinkService
                        ?.observeAssignmentInTransaction?.(transaction, branchid, createdScheduleId) ?? false);
                }
            };
            // Preserve the legacy write order. Explicit allocation saves wait
            // for the period correction before handing over the active row.
            if (!configured && (handoverNeeded || allocation)) await saveStaffing(requestedPeriod);

            Object.assign(clientUpdateData, {
                name: params.name,
                address: params.address === undefined ? undefined : params.address,
                phone: params.phone === undefined ? undefined : params.phone,
                phoneNormalized: normalizedPhoneUpdate,
                type: lockedPricing?.type,
                duration: duration === undefined ? undefined : duration,
                fullPrice: lockedPricing?.fullPrice,
                grant: lockedPricing?.grant,
                actualPrice: lockedPricing?.actualPrice,
                startDate: startDateUpdate,
                endDate: endDateUpdate,
                careCenter: params.careCenter === undefined ? undefined : params.careCenter,
                voucherClient: params.voucherClient,
                birthday: params.birthday === undefined ? undefined : params.birthday,
                dueDate: dueDateUpdate,
                birthDate: birthDateUpdate,
                serviceStatus: savedServiceStatus,
                breastPump: params.breastPump,
                allowSaturdayService: params.allowSaturdayService,
                allowSundayService: params.allowSundayService,
                allowHolidayService: params.allowHolidayService,
                eDocId: params.eDocId === undefined ? undefined : params.eDocId,
                areaId: params.areaId === undefined ? undefined : params.areaId,
                smsAutomationEnabled: params.smsAutomationEnabled,
            } satisfies Prisma.clientUncheckedUpdateManyInput);
            const reevaluationScheduleIds: (number | null)[] = [];
            const deferDateIntents = !!startDateChangeDecision && configured && !!allocation && !allocation.unchanged;
            const previousServiceDays = {
                allowSaturdayService: currentClient.allowSaturdayService,
                allowSundayService: currentClient.allowSundayService,
                allowHolidayService: currentClient.allowHolidayService,
            };
            const serviceDays = mergeServiceDayPolicy(currentClient, params);
            let finalPeriod = requestedPeriod;
            if (!deferDateIntents) await writeClientFields();
            const startDateChange = startDateChangeDecision
                ? await this.serviceRecordStartDateChangeService?.applyInTransaction(transaction, {
                    ...scope,
                    decision: startDateChangeDecision,
                    datePolicy: resolved?.kind === "SLIDE" ? "consecutive" : "slide",
                    newStartDate: startDateUpdate ?? null,
                    actorUserId: params.actorUserId,
                    calendar,
                    previousServiceDays,
                    ...(resolved?.kind === "SLIDE" ? {
                        validateCorrectedPeriods: (periods) =>
                            assertCorrectedSchedulePeriodsDoNotOverlap(transaction, { ...scope, periods }),
                    } : {}),
                    ...(deferDateIntents ? {
                        allocationSave: {
                            clientPeriod: {
                                endDate: lockedMergedServicePeriod.endDate,
                                allowSaturdayService: serviceDays.saturday,
                                allowSundayService: serviceDays.sunday,
                                allowHolidayService: serviceDays.holiday,
                            },
                            beforePeriodWrite: async (periods) => {
                                const corrected = periods.find(({ scheduleId }) => scheduleId === currentSchedule?.id);
                                if (corrected) finalPeriod = handoverPeriod(corrected.startDate, corrected.startDate, corrected.endDate);
                                await validateSchedule(finalPeriod);
                                await writeClientFields();
                            },
                            collectReevaluationSchedules: (ids) => reevaluationScheduleIds.push(...ids),
                        },
                    } : {}),
                })
                : null;
            if (resolved?.kind === "TRIM") {
                await this.serviceRecordEndDateChangeService!.applyTrimInTransaction(transaction, {
                    branchId: branchid,
                    clientId: id,
                    trim: resolved.classification.trim ?? [],
                    actorUserId: params.actorUserId,
                    calendar,
                    // A resolved TRIM requires a non-null requested end date.
                    endDate: endDateUpdate!.toISOString().slice(0, 10),
                    previousEndDate: currentClient.endDate?.toISOString().slice(0, 10) ?? null,
                });
            }
            if (configured && allocation) await saveStaffing(finalPeriod);
            if (configured && allocation && !allocation.unchanged && !configuredPreBooking) {
                const finalScheduleId = handoverNeeded ? createdScheduleId : currentSchedule?.id ?? null;
                const supersededScheduleIds = reevaluationScheduleIds.filter(
                    (scheduleId): scheduleId is number => scheduleId !== null && scheduleId !== finalScheduleId,
                );
                if (replacedScheduleId !== null) supersededScheduleIds.push(replacedScheduleId);
                const intentAt = new Date();
                await persistReevaluationIntents(transaction, {
                    ...scope, scheduleIds: createdScheduleId === null ? [finalScheduleId] : [], supersededScheduleIds, intentAt,
                });
                if (createdScheduleId !== null) {
                    // A fresh assignment needs the immediate notice and the record link
                    // from the same durable intent for the committed schedule.
                    await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                        ...scope, scheduleId: createdScheduleId, includePast: true, intentAt,
                    });
                    assignmentIntentAt = intentAt;
                }
            }
            // Service-day flags follow the ordinary lifecycle sync; existing session
            // dates and any explicitly supplied end date are not re-laid.
            let recordBecameComplete = false;
            const deferCompletion = () => { recordBecameComplete = true; };
            const syncedRecords = (await this.serviceRecordLifecycleService?.ensureAllForClient(
                id, transaction, calendar, lockedBinding?.caseId, deferCompletion, { deferSessionCut: true },
            )) ?? [];
            // Lifecycle sync leaves finalized cases alone, so a date edit moves them here.
            if (lockedHasDateUpdate) {
                await this.serviceRecordLifecycleService?.syncFinalizedPeriods?.(id, transaction, branchid);
            }
            for (const record of syncedRecords) {
                const required = resolved?.sessionCounts.get(record.id)
                    ?? startDateChange?.restoreByCase?.get(record.id)
                    ?? (syncedRecords.length === 1 ? startDateChange?.restoreRequiredSessionCount : null);
                if (required != null && record.requiredSessionCount !== required) {
                    await transaction.service_record_case.update({
                        where: { id: record.id, branchId: branchid },
                        data: { requiredSessionCount: required },
                    });
                    await this.serviceRecordLifecycleService?.recompute(record.id, transaction, calendar, {
                        preserveVersion: false, onFirstCompletion: deferCompletion,
                    });
                }
            }
            await reconcileClientSessionCut(transaction, scope, beforeCounts);
            if (
                automationImpact
                && automationImpact.availability === "available"
                && automationImpact.complete
                && automationImpact.effects.length > 0
            ) {
                const clientEffects = automationImpact.effects.filter(
                    (effect): effect is AgentAutomationEffect => effect.kind === "client-rule" || effect.kind === "caregiver-service",
                );
                if (clientEffects.length > 0) {
                    await this.agentAutomationRecordStore!.appendOrdinarySuccessors(transaction, {
                        branchId: branchid,
                        clientId: id,
                        mutationId: ordinaryMutationId,
                        operation: "client-write",
                        effects: clientEffects,
                    });
                }
            }
            await this.recordContractInfoChangeInTransaction(transaction, branchid, id, currentClient, params.actorUserId);
            if (recordBecameComplete) {
                clientLatched = await this.serviceRecordLifecycleService?.applyCompletionInTransaction(transaction, scope) ?? false;
            }
            await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(transaction, branchid, id, priorStatusInputs);
            await enqueueContractEndDateSync(transaction, { ...scope, previousEndDate: currentClient.endDate });
        };

        if (this.messageAutomationBranchLockService) {
            await this.messageAutomationBranchLockService.runExclusive(branchid, writeTransaction);
        } else {
            await this.prismaService.$transaction(writeTransaction);
        }

        if (clientLatched) await this.serviceRecordLifecycleService?.dispatchCompletionMessages(branchid, id);
        if (replacedScheduleId !== null) {
            await this.revokeServiceRecordLinkAfterCommit(id, replacedScheduleId);
        }
        const updatedClient = await this.findClientByIdUsecase.execute(branchid, id);
        if (!updatedClient) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        if (identicalAllocationRetry || copaymentDateOnly) return this.attachUpdatedClient(branchid, updatedClient);
        const updatedPhone = normalizePhone(updatedClient.phone);
        if (updatedPhone) {
            await this.linkContractDocumentsByPhone(branchid, updatedClient, updatedPhone);
        }
        if (this.triggerService) {
            await this.triggerService.syncClientRulesForClient(branchid, id, false).catch((error) => {
                this.logger.error(`Failed to sync client trigger rules: ${error}`);
            });
            if (!configuredPreBooking && clientNameSupplied && !assignmentIntentAt) {
                try {
                    const refreshed = await this.triggerService.syncEmployeeAssignmentRulesForClient(branchid, id);
                    if (refreshed === false) {
                        await this.persistEmployeeAssignmentRefreshIntents(branchid, id);
                    }
                } catch (error) {
                    this.logger.error(`Failed to sync employee assignment triggers for client ${id}: ${error}`);
                    await this.persistEmployeeAssignmentRefreshIntents(branchid, id);
                }
            }
        }
        if (createdScheduleId !== null && !configuredPreBooking) {
            if (assignmentIntentAt) {
                await this.messageAutomationIntentService.fulfillScheduleIntent({
                    branchId: branchid, scheduleId: createdScheduleId, includePast: true, intentAt: assignmentIntentAt,
                }).catch((error) => {
                    this.logger.error(`Failed to fulfill assignment message intent: ${error}`);
                });
            } else {
                if (!clientNameSupplied) {
                    await this.triggerService
                        ?.syncEmployeeAssignmentRulesForSchedule(branchid, createdScheduleId, true)
                        ?.catch((error) => {
                            this.logger.error(`Failed to sync employee assignment triggers: ${error}`);
                        });
                }
                if (!createdWhilePreBooking) await this.scheduleFreshRecordLink(createdScheduleId);
            }
        }
        await this.recheckRecordLinkTransition(branchid, id, priorStatusInputs, updatedClient);
        return this.attachUpdatedClient(branchid, updatedClient);
    }

    /**
     * Writes only the explicitly supplied service-day flags of a reused client
     * under the client-owned write lock, preserving existing session dates and periods.
     */
    private async applyReusedClientServiceDays(
        branchId: string,
        clientId: number,
        patch: Partial<Record<ServiceDayFlagField, boolean>>,
    ): Promise<void> {
        const work = async (transaction: Prisma.TransactionClient): Promise<void> => {
            await lockServiceRecordWriteSet(transaction, { branchId, clientId });
            await transaction.client.updateMany({
                where: { id: clientId, branchId },
                data: patch,
            });
        };
        if (this.messageAutomationBranchLockService) {
            await this.messageAutomationBranchLockService.runExclusive(branchId, work);
        } else {
            await this.prismaService.$transaction(work);
        }
    }

    private withRecordLinkWrite<T>(branchId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
        return this.messageAutomationBranchLockService
            ? this.messageAutomationBranchLockService.runExclusive(branchId, work)
            : this.prismaService.$transaction(work);
    }

    private async scheduleFreshRecordLink(scheduleId: number): Promise<void> {
        await this.serviceRecordLinkService?.scheduleForServiceStart(scheduleId).catch((error) => {
            this.logger.error(`Failed to schedule service-record link SMS: ${error}`);
        });
    }

    private async recheckRecordLinkTransition(
        branchId: string, clientId: number, before: RecordLinkStatusInputs | null, after: RecordLinkStatusInputs,
    ): Promise<void> {
        const now = new Date();
        if (!before || recordLinkClientStatus(before, now) !== SERVICE_STATUS.PRE_BOOKING
            || !permitsRecordLinkRecovery(recordLinkClientStatus(after, now))) return;
        await this.serviceRecordLinkService?.recheckClientRecovery?.(branchId, clientId).catch((error) => {
            this.logger.error(`Failed to recheck service-record link recovery for client ${clientId}: ${error}`);
        });
    }

    private async readTerminationWindow(
        tx: Prisma.TransactionClient,
        scope: TerminationScope,
    ): Promise<TerminationWindow> {
        const schedule = await readTerminationWindowSource(tx, scope);
        if (!schedule) return null;

        // Match currentProvider's owner and phone checks on the still-live schedule.
        const acceptsEmployee = (employee: typeof schedule.primaryEmployee) =>
            employee.branchId === scope.branchId && employee.deletedAt === null && /\d/.test(employee.phone ?? "");
        const owners = schedule.recordBabyAssignments;
        const employeeIds = new Set(owners
            .filter(({ employee, baby }) => acceptsEmployee(employee) && baby.recordCase?.finalizedAt === null)
            .map(({ employeeId }) => employeeId));

        const employeeId = schedule.primaryEmployeeId;
        if (!employeeIds.has(employeeId) && acceptsEmployee(schedule.primaryEmployee)) {
            const target = await resolveServiceRecordCaseTarget(tx, scope);
            if (target.kind === "resolved" && target.babyId === null) {
                const [owner, otherOwner] = owners;
                const permitsUnbound = target.babyCount === null || (
                    target.babyCount === 1 && owner && !otherOwner && owner.employeeId === employeeId
                    && !await hasConflictingUnboundCaseHistory(tx, {
                        ...scope, scheduleId: schedule.id, employeeId, babyId: owner.babyId,
                    })
                );
                if (permitsUnbound) {
                    const serviceCase = await tx.service_record_case.findFirst({
                        where: { ...scope, id: target.caseId },
                        select: { finalizedAt: true },
                    });
                    if (serviceCase?.finalizedAt === null) employeeIds.add(employeeId);
                }
            }
        }

        return { scheduleId: schedule.id, employeeIds: [...employeeIds].sort((a, b) => a - b) };
    }

    /** The caller holds the branch and service-record write-set locks. */
    async terminateInTransaction(
        tx: Prisma.TransactionClient,
        scope: TerminationScope,
        actor: { userId: string | null },
        now: Date,
        options: { messages?: "core" | "caller"; expectedClientVersion?: string; reason?: string } = {},
    ): Promise<{ alreadyTerminated: true } | { alreadyTerminated: false; marker: TerminationRequestedMarker }> {
        const { branchId, clientId } = scope;
        const before = await this.clientRepository.findByIdForUpdate(branchId, clientId, tx);
        if (!before) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        if (options.expectedClientVersion !== undefined && options.expectedClientVersion !== clientAgentTargetVersion(before)) {
            throw new ClientTargetVersionMismatchError();
        }
        if (before.serviceStatus === SERVICE_STATUS.TERMINATED) return { alreadyTerminated: true };

        const window = await this.readTerminationWindow(tx, scope);
        const source = await readTerminationSnapshotSource(tx, scope);
        if (!source) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        const snapshot = buildTerminationSnapshot(source.client, source.schedules);
        const stampedScheduleIds = source.schedules.filter(({ terminatedAt }) => terminatedAt === null).map(({ id }) => id);

        await tx.client.updateMany({
            where: { id: clientId, branchId },
            data: { serviceStatus: SERVICE_STATUS.TERMINATED },
        });
        await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(tx, branchId, clientId, before);
        if (this.agentAutomationRecordStore) {
            const schedules = await tx.employee_schedule.findMany({
                where: scope, select: { id: true }, orderBy: { id: "asc" },
            });
            const ordinaryMutationId = randomUUID();
            await this.agentAutomationRecordStore.appendScheduleWriteFence(tx, {
                ...scope, mutationId: ordinaryMutationId, scheduleIds: schedules.map(({ id }) => id),
            });
        }

        const caseRows = await tx.service_record_case.findMany({
            where: scope,
            select: { id: true, status: true, version: true, requiredSessionCount: true },
            orderBy: { id: "asc" },
        });
        const cases = caseRows.map(({ id, status, version, requiredSessionCount }) => ({ id, status, version, count: requiredSessionCount }));
        await tx.employee_schedule.updateMany({
            where: { ...scope, replaced: false, terminatedAt: null },
            data: { terminatedAt: now },
        });
        await this.serviceRecordLifecycleService?.markTerminated(clientId, tx, branchId);
        if (options.messages !== "caller") {
            await cancelTerminatedClientAutomaticJobsInTransaction(tx, scope, now);
        }

        const marker = await appendTerminationRequestedMarker(tx, scope, {
            actorUserId: isUUID(actor.userId ?? "") ? actor.userId : null,
            terminatedAt: now, closesAt: nextTerminationMidnight(now), window, stampedScheduleIds, snapshot, cases,
        });
        return { alreadyTerminated: false, marker };
    }

    async terminateService(
        branchId: string,
        clientId: number,
        reason?: string,
        actorUserId?: string | null,
    ) {
        const client = await this.findClientByIdUsecase.execute(branchId, clientId);
        if (!client) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        this.logger.log(`Terminating service for client ${clientId}` + (reason ? `: ${reason}` : ""));

        const scope = { branchId, clientId };
        const result = await this.withRecordLinkWrite(branchId, async (tx) => {
            const schedules = await tx.employee_schedule.findMany({
                where: scope,
                select: { id: true, primaryEmployeeId: true, secondaryEmployeeId: true },
                orderBy: { id: "asc" },
            });
            const scheduleIds = schedules.map(({ id }) => id);
            await lockServiceRecordWriteSet(tx, {
                ...scope,
                expectedScheduleIds: scheduleIds,
                scheduleIds,
                employeeIds: schedules.flatMap(({ primaryEmployeeId, secondaryEmployeeId }) => [primaryEmployeeId, secondaryEmployeeId]),
            });
            return this.terminateInTransaction(tx, scope, { userId: actorUserId ?? null }, new Date(), { reason });
        });
        if (!result.alreadyTerminated && this.triggerService) {
            await this.triggerService.syncClientRulesForClient(branchId, clientId, false).catch((error) => {
                this.logger.error(`Failed to sync client trigger rules: ${error}`);
            });
        }

        const updated = await this.findClientByIdUsecase.execute(branchId, clientId);
        if (!updated) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        const answer = await this.attachUpdatedClient(branchId, updated);
        if (this.clientEndDateChangeService) {
            try {
                const termination = await this.clientEndDateChangeService.previewTermination(
                    branchId, clientId, { actorUserId, now: new Date() },
                );
                return Object.assign(answer, { termination });
            } catch (error) {
                this.logger.warn(
                    `Failed to read termination preview for client ${clientId}: ${error instanceof Error ? error.message : String(error)}`,
                );
            }
        }
        return answer;
    }

    /** Close a pending marker under the caller's client write lock. */
    async resolvePendingTerminationInTransaction(
        tx: Prisma.TransactionClient,
        scope: TerminationScope,
        reason: "reverted" | "superseded",
        actor: { userId: string | null },
        now: Date,
    ): Promise<boolean> {
        const state = await readLatestTerminationState(tx, scope);
        if (!isTerminationPending(state)) return false;

        const { id, stampedScheduleIds } = state.requested;
        for (const scheduleId of stampedScheduleIds) {
            await closeScheduleAllocation(tx, scope, scheduleId);
        }
        await appendTerminationResolutionMarker(tx, { ...scope, id }, {
            kind: "skipped", reason, actorUserId: isUUID(actor.userId ?? "") ? actor.userId : null, createdAt: now,
        });
        return true;
    }

    /**
     * Request a provider replacement for a client
     * Sets serviceStatus to 'replacement_requested' to indicate pending change
     * @param clientId - The client ID
     * @param newPrimaryEmployeeId - The new primary employee to assign
     * @param newSecondaryEmployeeId - Optional new secondary employee
     */
    async requestReplacement(
        branchid: string,
        clientId: number,
        newPrimaryEmployeeId: number,
        newSecondaryEmployeeId?: number | null,
    ): Promise<ClientEntity> {
        const client = await this.findClientByIdUsecase.execute(branchid, clientId);
        if (!client) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }

        // This preflight only validates the caller's snapshot. The actual
        // replacement period is derived again from the locked client below.
        mergeAndValidateClientServicePeriod(client, {});

        this.logger.log(
            `Replacement requested for client ${clientId}: ` +
            `new primary=${newPrimaryEmployeeId}, secondary=${newSecondaryEmployeeId ?? "none"}`
        );

        let replacedScheduleId: number | null = null;
        const ordinaryMutationId = randomUUID();
        // The lifecycle sync reads the branch calendar through the root client,
        // so it is resolved before the owning transaction takes a connection.
        const calendar = await this.serviceRecordLifecycleService
            ?.resolveCalendarBeforeTransaction(clientId);
        const replacementSchedule = await this.withRecordLinkWrite(branchid, async (transaction) => {
            // Lock the full historical schedule/employee union before any
            // case or schedule write. The requested providers are part of the
            // same deterministic employee lock set.
            await lockServiceRecordWriteSet(transaction, {
                branchId: branchid,
                clientId,
                employeeIds: [newPrimaryEmployeeId, newSecondaryEmployeeId],
            });

            const completeWriteSurface = typeof transaction.$queryRaw === "function"
                && typeof transaction.employee_schedule?.findMany === "function"
                && typeof transaction.service_record_case?.findUnique === "function";
            const lockedClient = typeof transaction.client.findUnique === "function"
                ? await transaction.client.findUnique({
                    where: { id: clientId },
                    select: {
                        id: true,
                        branchId: true,
                        address: true,
                        startDate: true,
                        endDate: true,
                        duration: true,
                        serviceStatus: true,
                        bookingConfirmedAt: true,
                    },
                })
                : null;
            if (
                completeWriteSurface
                && (!lockedClient || (
                    lockedClient.branchId !== null
                    && lockedClient.branchId !== branchid
                ))
            ) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            const currentClient = lockedClient ?? client;
            // Rule 기록-09: a 예약 전 client has no service-record case and no
            // provider link. A replacement would write replacement_requested,
            // which makes ensureForClient create the case and lets the link
            // gate pass, so it is refused before anything is written.
            if (getEffectiveClientServiceStatus(
                currentClient.serviceStatus ?? null,
                currentClient.startDate ?? null,
                currentClient.endDate ?? null,
                currentClient.bookingConfirmedAt,
            ) === SERVICE_STATUS.PRE_BOOKING) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/id",
                    code: "INVALID_VALUE",
                    detail: PRE_BOOKING_REPLACEMENT_REFUSAL_DETAIL,
                    location: "path",
                }));
            }
            mergeAndValidateClientServicePeriod(currentClient, {});
            // Use the owning transaction's timestamp so a client edit that
            // waited on this lock cannot derive a replacement from a stale
            // preflight clock or an invented value.
            // The handover is dated by the Korean calendar day of that instant.
            const now = await this.transactionNow(transaction);
            const replacementStartDate = this.kstCalendarDay(now);
            const replacementEndDate = currentClient.endDate
                && currentClient.endDate.getTime() >= replacementStartDate.getTime()
                ? currentClient.endDate
                : new Date(replacementStartDate.getTime() + DEFAULT_SERVICE_PERIOD_MS);
            const currentSchedule = await transaction.employee_schedule.findFirst({
                where: { clientId, branchId: branchid, replaced: false },
                orderBy: { id: "desc" },
            });
            const scope = { branchId: branchid, clientId };
            const snapshot = (await loadClientAllocations(transaction, branchid, [clientId])).get(clientId);
            const allocation = await planLegacyClientAllocation(transaction, snapshot, {
                primaryEmployeeId: newPrimaryEmployeeId,
                secondaryEmployeeId: newSecondaryEmployeeId ?? null,
                primaryPointer: "/newPrimaryEmployeeId",
                secondaryPointer: "/newSecondaryEmployeeId",
            }, true);
            assertEmployeeAssignmentShape(newPrimaryEmployeeId, newSecondaryEmployeeId ?? null, {
                primary: "/newPrimaryEmployeeId", secondary: "/newSecondaryEmployeeId",
            });
            const retainedEmployeeIds = new Set(
                (snapshot ? allocationProjection(snapshot).providers.map(({ employeeId }) => employeeId)
                    : [currentSchedule?.primaryEmployeeId ?? null, currentSchedule?.secondaryEmployeeId ?? null])
                    .filter((employeeId): employeeId is number => employeeId !== null),
            );
            await this.assertAllowedEmployees(
                branchid,
                newPrimaryEmployeeId,
                newSecondaryEmployeeId ?? null,
                transaction,
                retainedEmployeeIds,
                true,
                allocation?.providers.map(({ employeeId }) => employeeId),
            );
            await assertNoActiveEmployeeScheduleOverlap(transaction, {
                branchId: branchid,
                clientId,
                primaryEmployeeId: newPrimaryEmployeeId,
                secondaryEmployeeId: newSecondaryEmployeeId ?? null,
                startDate: replacementStartDate,
                endDate: replacementEndDate,
                replaced: false,
                excludeScheduleId: currentSchedule?.id,
            });
            if (currentClient.serviceStatus === SERVICE_STATUS.TERMINATED) {
                await this.resolvePendingTerminationInTransaction(transaction, scope, "reverted", { userId: null }, now);
            }
            const updateResult = await transaction.client.updateMany({
                where: { id: clientId, branchId: branchid },
                data: { serviceStatus: SERVICE_STATUS.REPLACEMENT_REQUESTED },
            });
            if (updateResult.count === 0) {
                throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
            }

            if (currentSchedule) {
                await this.agentAutomationRecordStore?.appendScheduleWriteFence(transaction, {
                    branchId: branchid,
                    clientId,
                    mutationId: ordinaryMutationId,
                    scheduleIds: [currentSchedule.id],
                });
                await transaction.employee_schedule.update({
                    where: { id: currentSchedule.id },
                    data: {
                        replaced: true,
                        endDate: employeeScheduleReplacementEndDate(replacementStartDate, currentSchedule.startDate),
                    },
                });
                replacedScheduleId = currentSchedule.id;
            }

            const createdSchedule = await transaction.employee_schedule.create({
                data: {
                    clientId,
                    branchId: branchid,
                    primaryEmployeeId: newPrimaryEmployeeId,
                    secondaryEmployeeId: newSecondaryEmployeeId ?? null,
                    workAddress: currentClient.address ?? "",
                    startDate: replacementStartDate,
                    endDate: replacementEndDate,
                    replaced: false,
                },
            });
            if (allocation) await persistClientAllocation(transaction, scope, allocation, createdSchedule.id, currentSchedule?.id ?? null);
            await this.serviceRecordLifecycleService?.ensureAllForClient(clientId, transaction, calendar);
            return createdSchedule;
        });
        if (replacedScheduleId !== null) {
            await this.revokeServiceRecordLinkAfterCommit(clientId, replacedScheduleId);
        }
        await this.triggerService
            ?.syncEmployeeAssignmentRulesForSchedule(branchid, replacementSchedule.id, true)
            ?.catch((error) => {
                this.logger.error(`Failed to sync replacement assignment triggers: ${error}`);
            });
        await this.serviceRecordLinkService
            ?.scheduleForServiceStart(replacementSchedule.id)
            ?.catch((error) => {
                this.logger.error(`Failed to schedule replacement service-record link SMS: ${error}`);
            });

        const updatedClient = await this.findClientByIdUsecase.execute(branchid, clientId);
        if (!updatedClient) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        return this.attachAllocation(branchid, updatedClient);
    }

    /**
     * Complete a replacement and restore service to active status
     * Call this after the replacement has been processed
     * @param clientId - The client ID
     */
    async completeReplacement(branchid: string, clientId: number): Promise<ClientEntity> {
        const client = await this.findClientByIdUsecase.execute(branchid, clientId);
        if (!client) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }

        this.logger.log(`Completing replacement for client ${clientId}`);

        // SAVED computation: loaded before the transaction opens (see
        // terminateService).
        const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const { updatedClient, priorStatusInputs } = await this.withRecordLinkWrite(branchid, async (transaction) => {
            const schedules = transaction.employee_schedule?.findMany
                ? await transaction.employee_schedule.findMany({
                    where: { clientId, branchId: branchid },
                    select: {
                        id: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                    orderBy: { id: "asc" },
                })
                : [];
            await lockServiceRecordWriteSet(transaction, {
                branchId: branchid,
                clientId,
                expectedScheduleIds: schedules.map((schedule) => schedule.id),
                scheduleIds: schedules.map((schedule) => schedule.id),
                employeeIds: schedules.flatMap((schedule) => [
                    schedule.primaryEmployeeId,
                    schedule.secondaryEmployeeId,
                ]),
            });
            // Re-read the locked client before deriving the replacement status;
            // the pre-transaction snapshot can be stale after a concurrent
            // date edit.
            const lockedClient = await this.clientRepository.findByIdForUpdate(
                branchid,
                clientId,
                transaction,
            );
            if (!lockedClient) {
                throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
            }
            if (lockedClient.serviceStatus !== SERVICE_STATUS.REPLACEMENT_REQUESTED) {
                throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            }
            const computedStatus = await loadClientServiceStatus(transaction, branchid, clientId, {
                ...lockedClient, serviceStatus: null,
            });
            const updated = await this.updateClientUsecase.execute(branchid, clientId, {
                serviceStatus: computedStatus,
            }, transaction, calendar);
            await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(transaction, branchid, clientId, lockedClient);
            await this.serviceRecordLifecycleService?.ensureAllForClient(clientId, transaction, calendar);
            return {
                updatedClient: updated,
                priorStatusInputs: {
                    serviceStatus: lockedClient.serviceStatus ?? null,
                    bookingConfirmedAt: lockedClient.bookingConfirmedAt,
                    startDate: lockedClient.startDate ?? null,
                    endDate: lockedClient.endDate ?? null,
                },
            };
        });
        await this.recheckRecordLinkTransition(branchid, clientId, priorStatusInputs, updatedClient);
        return this.attachAllocation(branchid, updatedClient);
    }

    /**
     * Confirm a booking (rule 고객-04): the only way a client leaves 예약 전.
     * Stores `bookingConfirmedAt` and the date-derived status in one direct
     * write under the client row lock, then repairs the service-record
     * lifecycle in the same transaction. A client that is already confirmed is
     * returned untouched and no follow-up runs, so a double click is safe.
     */
    async confirmBooking(branchid: string, clientId: number): Promise<ClientEntity> {
        const client = await this.findClientByIdUsecase.execute(branchid, clientId);
        if (!client) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }

        this.logger.log(`Confirming booking for client ${clientId}`);

        // SAVED computation: loaded before the transaction opens (see
        // completeReplacement).
        const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
        const refuse = (detail: string): never => {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/id",
                code: "INVALID_VALUE",
                detail,
                location: "path",
            }));
        };
        let configuredScheduleId: number | null = null;
        let intentAt: Date | undefined;
        const priorStatusInputs = await this.withRecordLinkWrite(branchid, async (transaction) => {
            const schedules = transaction.employee_schedule?.findMany
                ? await transaction.employee_schedule.findMany({
                    where: { clientId, branchId: branchid },
                    select: {
                        id: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                    orderBy: { id: "asc" },
                })
                : [];
            // Every outcome is judged on the locked row, never on the
            // pre-transaction snapshot. The write-set helper takes the client
            // row lock first, so locking the same row here keeps the lock
            // order unchanged and lets a client deleted before the lock answer
            // not-found instead of the helper's write-target-changed conflict.
            const lockedClient = await this.clientRepository.findByIdForUpdate(
                branchid,
                clientId,
                transaction,
            );
            if (!lockedClient) {
                throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
            }
            await lockServiceRecordWriteSet(transaction, {
                branchId: branchid,
                clientId,
                expectedScheduleIds: schedules.map((schedule) => schedule.id),
                scheduleIds: schedules.map((schedule) => schedule.id),
                employeeIds: schedules.flatMap((schedule) => [
                    schedule.primaryEmployeeId,
                    schedule.secondaryEmployeeId,
                ]),
            });
            if (
                lockedClient.serviceStatus === SERVICE_STATUS.TERMINATED
                || lockedClient.serviceStatus === SERVICE_STATUS.REPLACEMENT_REQUESTED
            ) {
                return refuse("종료되었거나 교체 요청 중인 고객은 예약을 확정할 수 없습니다.");
            }
            if (lockedClient.bookingConfirmedAt) {
                return null;
            }
            if (!lockedClient.startDate || !lockedClient.endDate) {
                return refuse("서비스 시작일과 종료일을 먼저 입력해 주세요.");
            }
            const snapshot = (await loadClientAllocations(transaction, branchid, [clientId])).get(clientId);
            const hasBabyAllocation = snapshot?.fetalConfirmation === "CONFIRMED"
                && !await readBackfilledScalarHousehold(transaction, { branchId: branchid, clientId });
            const now = new Date();
            const updateResult = await transaction.client.updateMany({
                where: { id: clientId, branchId: branchid },
                data: {
                    bookingConfirmedAt: now,
                    serviceStatus: await loadClientServiceStatus(transaction, branchid, clientId, {
                        startDate: lockedClient.startDate, endDate: lockedClient.endDate,
                        serviceStatus: null, bookingConfirmedAt: now,
                    }, now),
                },
            });
            if (updateResult.count === 0) {
                throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
            }
            if (hasBabyAllocation) {
                configuredScheduleId = snapshot.employeeSchedules[0]?.id ?? null;
            } else {
                await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(transaction, branchid, clientId, lockedClient);
            }
            await this.serviceRecordLifecycleService?.ensureAllForClient(clientId, transaction, calendar);
            if (configuredScheduleId !== null) {
                intentAt = now;
                await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                    branchId: branchid, clientId, scheduleId: configuredScheduleId, includePast: true, intentAt: now,
                });
            }
            return {
                serviceStatus: lockedClient.serviceStatus ?? null,
                bookingConfirmedAt: lockedClient.bookingConfirmedAt ?? null,
                startDate: lockedClient.startDate,
                endDate: lockedClient.endDate,
            };
        });

        const updatedClient = await this.findClientByIdUsecase.execute(branchid, clientId);
        if (!updatedClient) {
            throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
        }
        // Already confirmed: nothing was written, so no follow-up may run.
        if (!priorStatusInputs) return this.attachAllocation(branchid, updatedClient);

        await this.triggerService?.syncClientRulesForClient(branchid, clientId, false).catch((error) => {
            this.logger.error(`Failed to sync client trigger rules: ${error}`);
        });
        if (configuredScheduleId !== null) {
            await this.messageAutomationIntentService.fulfillScheduleIntent({
                branchId: branchid, scheduleId: configuredScheduleId, includePast: true, intentAt,
            }).catch((error) => {
                this.logger.error(`Failed to fulfill booking message intent: ${error}`);
            });
        } else {
            await this.recheckRecordLinkTransition(branchid, clientId, priorStatusInputs, updatedClient);
        }
        return this.attachAllocation(branchid, updatedClient);
    }

    async delete(branchid: string, id: number): Promise<void> {
        const outcome = await this.deleteClientUsecase.execute(branchid, id);
        // A client with history is tombstoned in the delete transaction, which also ends
        // its open assignments and cancels its pending messages. Outstanding service-record
        // links die with those assignments, as in terminateService.
        if (outcome === "tombstoned") {
            const schedules = await this.prismaService.employee_schedule.findMany({
                where: { clientId: id, branchId: branchid, replaced: false },
                select: { id: true },
            });
            for (const schedule of schedules) {
                await this.revokeServiceRecordLinkAfterCommit(id, schedule.id);
            }
        }
        // Keep this legacy cleanup hook after a successful delete.
        await this.triggerService?.cancelPendingJobsForClientDeletion(branchid, id);
    }

    async getServiceRecordMissing(branchId: string): Promise<{
        count: number;
        recordCount: number;
        items: Array<{
            clientId: number;
            clientName: string;
            caseId: string;
            rank: number | null;
            babyCount: number | null;
            babyName?: string | null;
            legacyName: string | null;
            primaryEmployeeName: string;
            unwrittenThroughSessionIndex: number;
        }>;
    }> {
        if (!branchId) return { count: 0, recordCount: 0, items: [] };

        const [candidates, calendar] = await Promise.all([
            this.clientRepository.findServiceRecordAlertCandidates(branchId),
            this.holidayCalendar.forBranch(branchId),
        ]);
        const items = findMissingServiceRecordAlertsWithProgress(candidates, branchId, calendar, new Date())
            .map(({ clientId, caseId, clientName, rank, babyCount, babyName, legacyName, primaryEmployeeName, unwrittenThroughSessionIndex }) => ({
                clientId, caseId, clientName, rank, babyCount, legacyName, primaryEmployeeName, unwrittenThroughSessionIndex,
                ...(babyName ? { babyName } : {}),
            }))
            .sort((left, right) => right.unwrittenThroughSessionIndex - left.unwrittenThroughSessionIndex
                || left.clientName.localeCompare(right.clientName, "ko")
                || left.clientId - right.clientId
                || (left.rank ?? Infinity) - (right.rank ?? Infinity));
        return { count: new Set(items.map(({ clientId }) => clientId)).size, recordCount: items.length, items };
    }

    async getStats(branchid: string): Promise<{
        activeClients: number;
        contractsNotSent: number;
        contractsPendingSignature: number;
        upcomingThisMonth: number;
        upcomingNextMonth: number;
    }> {
        const { stats } = await this.getStatsWithRecordCompletion(branchid, new Date());
        return stats;
    }

    private async getStatsWithRecordCompletion(branchid: string, now: Date): Promise<{
        stats: DashboardOverview["stats"];
        recordCompletion: ReadonlyMap<number, ClientRecordCompletion>;
    }> {
        // Month boundaries follow the Korean calendar date, as UTC-midnight dates
        // like the stored @db.Date start dates (the server runs in UTC).
        const { thisMonthStart, nextMonthStart, nextMonthEndExclusive } =
            getClientListDateRanges(now);

        const branchClients = await this.prismaService.client.findMany({
            where: { branchId: branchid, deletedAt: null },
            select: { id: true, startDate: true, endDate: true, serviceStatus: true, bookingConfirmedAt: true },
        });
        const recordCompletion = await loadClientRecordCompletion(this.prismaService, branchid, branchClients.map((client) => client.id));

        // Every figure below counts the DERIVED service status the client list shows
        // (resolveClientServiceState), never the stored column, which lags until the
        // lazy update runs. Month boundaries are the KST ones from getClientListDateRanges.
        const effectiveStatusByClientId = new Map<number, ServiceStatusType>();
        let activeClients = 0;
        let upcomingThisMonth = 0;
        let upcomingNextMonth = 0;
        for (const client of branchClients) {
            const effectiveStatus = resolveClientServiceState(
                client,
                recordCompletion.get(client.id) ?? "none",
                now,
            ).status;
            effectiveStatusByClientId.set(client.id, effectiveStatus);
            if (effectiveStatus === SERVICE_STATUS.ACTIVE) {
                activeClients++;
            } else if (effectiveStatus === SERVICE_STATUS.WAITING && client.startDate) {
                const startTime = client.startDate.getTime();
                if (startTime >= thisMonthStart.getTime() && startTime < nextMonthStart.getTime()) {
                    upcomingThisMonth++;
                } else if (startTime >= nextMonthStart.getTime() && startTime < nextMonthEndExclusive.getTime()) {
                    upcomingNextMonth++;
                }
            }
        }

        // 대시보드의 "검토 필요 문서"는 계약서 목록과 같은 규칙으로 센다: 제공기관
        // 검토 단계에 있고 검토 창(계약 종료 영업일 1일 전~)이 열린 문서만.
        const latestContracts = await this.findLatestContractByClientId(
            branchClients.map((client) => client.id),
        );
        const calendar = await this.holidayCalendar.forBranch(branchid);

        // "계약서 발송 필요": exactly the clients whose list row carries the "발송 필요"
        // contract badge — same effective service status, same latest-contract lookup
        // and the same business-day send window as the list (computeContractActionRequired).
        const contractsNotSent = branchClients.filter((client) =>
            this.computeContractActionRequired({
                clientId: client.id,
                now,
                serviceStatus: effectiveStatusByClientId.get(client.id) ?? null,
                startDate: client.startDate ?? null,
                endDate: client.endDate ?? null,
                hasActiveContractDocument: this.isActiveContractDocument(latestContracts.get(client.id)),
            }, calendar)?.reason === "발송 필요",
        ).length;

        const contractsPendingSignature = [...latestContracts].filter(([clientId, doc]) => {
            if (
                doc.permanentPurgeRequestedAt != null
                || isVoidedContractSignal(doc)
                || DELETED_DOCUMENT_STATUS_TYPES.has(doc.statusType.trim().padStart(3, "0"))
            ) {
                return false;
            }
            const endDate = doc.detailPayload && typeof doc.detailPayload === "object"
                ? extractEformsignContractEndDate(doc.detailPayload as unknown as EformsignApiDocumentResponse)
                : null;
            try {
                return resolveEformsignDocDisplayStatus({
                    id: doc.documentId,
                    current_status: {
                        status_type: doc.statusType,
                        step_type: doc.stepType,
                        step_name: doc.stepName,
                    },
                    ...(endDate ? { contract_end_date: endDate.toISOString().slice(0, 10) } : {}),
                }, now, calendar) === "review";
            } catch {
                // A contract end date outside the calendar's supported range must not fail the
                // whole dashboard request: leave this client out of the review-window count.
                this.warnCalendarSkip(clientId);
                return false;
            }
        }).length;

        return {
            stats: { activeClients, contractsNotSent, contractsPendingSignature, upcomingThisMonth, upcomingNextMonth },
            recordCompletion,
        };
    }

    async getDashboardOverview(
        branchid: string,
        limit = 50,
    ): Promise<DashboardOverview> {
        const [stats, clients] = await Promise.all([
            this.getStats(branchid),
            this.findAllPaginated(branchid, 1, limit),
        ]);

        return { stats, clients };
    }

    async getDashboardDue(
        branchid: string,
        { page, limit }: { page: number; limit: number },
    ): Promise<DashboardDue> {
        const now = new Date();
        const [candidates, { stats, recordCompletion }] = await Promise.all([
            this.clientRepository.findDashboardDueCandidates(branchid, now),
            this.getStatsWithRecordCompletion(branchid, now),
        ]);
        const dueCandidates = candidates.map((candidate) => ({
            id: candidate.id,
            serviceStatus: resolveClientServiceState(
                candidate,
                recordCompletion.get(candidate.id) ?? "none",
                now,
            ).status,
            startDate: candidate.startDate?.toISOString() ?? null,
            endDate: candidate.endDate?.toISOString() ?? null,
            allowSaturdayService: candidate.allowSaturdayService,
            allowSundayService: candidate.allowSundayService,
            allowHolidayService: candidate.allowHolidayService,
        }));
        const calendar = await this.holidayCalendar.forBranch(branchid);
        const { asOf, starting, ending } = selectDashboardDueClients(dueCandidates, now, calendar);
        const total = starting.length + ending.length;
        const offset = (page - 1) * limit;
        const entries = [...starting, ...ending].slice(offset, offset + limit);
        const clients = entries.length > 0
            ? await this.clientRepository.findByIds(branchid, entries.map(({ client }) => client.id))
            : [];
        const rows = await this.attachEmployeesToClients(clients, branchid, { now, recordCompletion });
        const rowsById = new Map(rows.map((row) => [row.id, row]));
        const data = entries.flatMap(({ client, due }) => {
            const row = rowsById.get(client.id);
            return row ? [{ ...row, due }] : [];
        });

        return {
            asOf,
            windowBusinessDays: DASHBOARD_DUE_WINDOW_BUSINESS_DAYS,
            stats,
            counts: { starting: starting.length, ending: ending.length, total },
            data,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit),
        };
    }

    async getActionRequiredAlerts(
        branchid: string,
        limit = 3,
    ): Promise<ClientActionRequiredAlert[]> {
        const now = new Date();
        const today = isoDateInKorea(now);
        const { todayStart } = getClientListDateRanges(now);

        // Display-only: one cached calendar instance serves both the cutoff
        // pre-filter and the per-client decision below.
        const calendar = await this.holidayCalendar.forBranch(branchid);

        // The window is business days, which spans more calendar days than its
        // count. computeActionRequired counts the business days in (today, start],
        // so a start inside the window is any date before the business day just past
        // it — including a weekend or holiday after the last one. Translate that into
        // an exclusive calendar bound so this pre-filter only narrows the scan;
        // computeActionRequired still decides (it alone knows whether the latest
        // document is active).
        // The bound is only an optimisation: when its horizon runs past the supported holiday
        // years (late December) scan without it; computeActionRequired still decides per client.
        let startDateBound: Prisma.clientWhereInput["startDate"] = { not: null };
        try {
            startDateBound = {
                lt: new Date(
                    `${calendar.addBusinessDays(today, CONTRACT_SEND_BUSINESS_DAYS_THRESHOLD + 1)}T00:00:00.000Z`,
                ),
            };
        } catch {
            this.logger.warn(
                "Action-required scan lookahead is outside the supported holiday calendar range; scanning without the start-date bound",
            );
        }

        const clients = await this.prismaService.client.findMany({
            where: {
                branchId: branchid,
                deletedAt: null,
                OR: [
                    { serviceStatus: SERVICE_STATUS.REPLACEMENT_REQUESTED },
                    {
                        startDate: startDateBound,
                        endDate: { gte: todayStart },
                        OR: [
                            clientListTabWhere(SERVICE_STATUS.WAITING, branchid, todayStart),
                            clientListTabWhere(SERVICE_STATUS.ACTIVE, branchid, todayStart),
                        ],
                    },
                ],
            },
            select: {
                id: true,
                name: true,
                createdAt: true,
                startDate: true,
                endDate: true,
                serviceStatus: true,
                bookingConfirmedAt: true,
            },
            orderBy: { createdAt: "desc" },
            take: Math.max(limit * 4, 12),
        });
        const recordCompletion = await loadClientRecordCompletion(this.prismaService, branchid, clients.map((client) => client.id));

        // Reads the latest contract, matching the badge — not the document
        // pinned by eDocId, which can lag behind a re-issued contract.
        const hasActiveDocumentByClientId = await this.findHasActiveContractDocumentByClientId(
            clients.map((client) => client.id),
        );

        return clients
            .map((client): ClientActionRequiredAlert | null => {
                const serviceStatus = resolveClientServiceState(client, recordCompletion.get(client.id) ?? "none", now).status;

                const actionRequired = this.computeActionRequired({
                    clientId: client.id,
                    serviceStatus,
                    startDate: client.startDate,
                    endDate: client.endDate,
                    hasActiveContractDocument: hasActiveDocumentByClientId.get(client.id) ?? false,
                    now,
                }, calendar);

                if (!actionRequired) {
                    return null;
                }

                return {
                    id: client.id,
                    name: client.name,
                    createdAt: client.createdAt ?? null,
                    ...actionRequired,
                };
            })
            .filter((alert): alert is ClientActionRequiredAlert => alert !== null)
            .sort((a, b) => a.priority - b.priority)
            .slice(0, limit);
    }
}

type ContractPhoneCandidate = {
    documentKind?: string | null;
    serviceRecordCaseId?: string | null;
    templateId?: string | null;
    stepRecipientSms?: string | null;
    customerPhone?: string | null;
    detailPayload?: Prisma.JsonValue | null;
};

function isMatchingContractPhoneCandidate(
    document: ContractPhoneCandidate,
    normalizedPhone: string,
    serviceRecordTemplateIds: ReadonlySet<string>,
): boolean {
    if (isServiceRecordEformsignDocument(document, serviceRecordTemplateIds)) {
        return false;
    }
    if (document.customerPhone) {
        return document.customerPhone === normalizedPhone;
    }
    if (
        typeof document.detailPayload === "object"
        && document.detailPayload !== null
        && !Array.isArray(document.detailPayload)
    ) {
        return eformsignCustomerPhone(
            document.detailPayload as unknown as EformsignApiDocumentResponse,
        ) === normalizedPhone;
    }
    return extractPhoneCandidates(document.stepRecipientSms).includes(normalizedPhone);
}

function sameMirrorGeneration(
    initialSourceUpdatedAt: Date | null | undefined,
    initialSyncedAt: Date | null | undefined,
    lockedSourceUpdatedAt: Date | null | undefined,
    lockedSyncedAt: Date | null | undefined,
): boolean {
    return initialSourceUpdatedAt?.getTime() === lockedSourceUpdatedAt?.getTime()
        && initialSyncedAt?.getTime() === lockedSyncedAt?.getTime();
}
