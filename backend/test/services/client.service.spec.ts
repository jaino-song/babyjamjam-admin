import type { StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { ClientController } from "interface/controllers/client.controller";
import { CreateClientDto, UpdateClientDto } from "interface/dto/client.dto";
import { ServiceRecordStartDateChangeService } from "application/services/service-record-start-date-change.service";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import type { ClientEndDateChangeFacts, IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import {
    CLIENT_LIVE_SCHEDULE_ORDER,
    clientLiveScheduleWhere,
} from "application/policies/employee-schedule-invariants.policy";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
// These business regressions model the explicit legacy/no-authority dependency.
// Real authority SQL and paired writer denials run in eformsign-contract-authority-writers.spec.ts.
jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

import { BadRequestException, ConflictException, InternalServerErrorException, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import { normalizeApiError, PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import { mapHttpProblem, sendProblemResponse } from "../../infrastructure/filters/problem-response";

import { ClientService } from "../../application/services/client.service";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { ClientTargetVersionMismatchError } from "application/usecases/client/update-client.usecase";
import { SERVICE_END_NOTICE_RULE_ID } from "domain/constants/service-end-notice-message";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION,
    CLIENT_TERMINATION_SKIPPED_ACTION,
} from "infrastructure/database/utils/client-termination-latch";
import { CONTRACT_INFO_FIELDS, ClientNoteService } from "../../application/services/client-note.service";
import { ServiceRecordLifecycleService } from "../../application/services/service-record-lifecycle.service";
import {
    CreateClientUsecase,
    DeleteClientUsecase,
    FindClientByIdUsecase,
    ListClientsPaginatedUsecase,
    ListClientsUsecase,
    UpdateClientUsecase,
} from "../../application/usecases/client";
import { LinkMirroredEformsignDocByPhoneUsecase } from "../../application/usecases/eformsign-doc";
import { MessageAutomationIntentService } from "../../application/services/message-automation-intent.service";
import { MessageTriggerService } from "../../application/services/message-trigger.service";
import { EformsignDocumentSnapshotService } from "../../application/services/eformsign-document-snapshot.service";
import { ServiceRecordLinkService } from "../../application/services/service-record-link.service";
import { SystemSettingService } from "../../application/services/system-setting.service";
import { ClientEntity } from "../../domain/entities/client.entity";
import { IClientRepository } from "../../domain/repositories/client.repository.interface";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { createKrBusinessDayCalendar, KOREAN_HOLIDAY_CALENDAR, KR_BUILTIN_CALENDAR } from "../../domain/utils/business-days";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import { cutNonVoucher, cutVoucher, neverCut } from "../utils/session-cut-fixture";
import { findManyFrom, matchesWhere } from "../utils/prisma-where-evaluator";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { ClientMapper } from "infrastructure/database/mapper/client.mapper";
import { clearSchemaCapabilityCache } from "infrastructure/database/schema-capabilities";
import { isActiveContractSignal } from "application/utils/current-contract-document";
import { legacyClientBadges } from "../../../packages/shared/src/client/badges";
import { ClientAutomationSourceReader } from "application/services/client-automation-source.reader";
import { ClientAutomationImpactService } from "application/services/client-automation-impact.service";
import { CaregiverTemplateResolverService } from "application/services/caregiver-template-resolver.service";
import { MessageTriggerRecipientResolverService, describeCaregiverMessageEffect } from "application/services/message-trigger-recipient-resolver.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import { buildSmsProviderAcceptanceKey, SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationRecordRefusedError, AgentAutomationRecordStoreService, agentAutomationTaskCommitReference } from "application/agent/agent-automation-record-store.service";
import { createAgentAutomationTerminalRecord, agentAutomationRecordKey } from "application/agent/agent-automation-terminal-record";
import { agentAutomationCoverageRecordDigest, agentAutomationCoverageScope } from "application/agent/agent-automation-coverage";
import { agentAutomationEffectDigest, agentAutomationRecordDigest, agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import type { AgentAutomationAuthority, AgentAutomationCoverage, AgentAutomationScope } from "domain/entities/agent-automation-consent";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import { MessageTriggerEventType, MessageTriggerOffsetType, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { defaultMessageAutomationPolicy } from "domain/entities/system-setting.entity";

import { createSmsProviderAttemptFixture } from "../fixtures/sms-provider-attempt.fixture";

/** A 2026 branch calendar: the built-in public holidays plus the given branch-added days off. */
const branchCalendar2026 = (extra: string[]) => createKrBusinessDayCalendar(
    [...(KOREAN_HOLIDAY_CALENDAR[2026] ?? []), ...extra],
    { supportedYears: [2026], version: "branch-test" },
);

describe("ClientService", () => {
    // ============================================
    // Test Fixtures & Setup
    // ============================================
    
    const createMockCreateClientUsecase = () => ({
        execute: jest.fn(),
        executeWithInitialSchedule: jest.fn(),
    });

    const createMockUpdateClientUsecase = () => ({
        execute: jest.fn(),
    });

    const createMockFindClientByIdUsecase = () => ({
        execute: jest.fn(),
    });

    const createMockListClientsUsecase = () => ({
        execute: jest.fn(),
    });

    const createMockListClientsPaginatedUsecase = () => ({
        execute: jest.fn(),
    });

    const createMockDeleteClientUsecase = () => ({
        execute: jest.fn(),
    });

    const createDeferred = <T = void>() => {
        let resolve!: (value: T | PromiseLike<T>) => void;
        const promise = new Promise<T>((resolvePromise) => {
            resolve = resolvePromise;
        });
        return { promise, resolve };
    };

    const createMockPrismaService = () => {
        const prisma = {
            employee_schedule: {
            create: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn(),
            findFirst: jest.fn(),
            findMany: jest.fn().mockResolvedValue([]),
            },
            employee: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
                findMany: jest.fn().mockImplementation(({ where }) =>
                    Promise.resolve(where.id.in.map((id: number) => ({
                        id,
                        name: `Employee ${id}`,
                        branchId: where.branchId ?? "org-1",
                        deletedAt: null,
                        openToNextWork: true,
                    }))),
                ),
            },
            client: {
                findFirst: jest.fn(),
                count: jest.fn().mockResolvedValue(0),
                update: jest.fn(),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                findUnique: jest.fn().mockImplementation(async ({ select }) => Object.keys(select ?? {}).join() === "eDocId" ? { eDocId: null } : null),
                findMany: jest.fn().mockResolvedValue([]),
            },
            eformsign_doc: {
                findMany: jest.fn().mockResolvedValue([]),
                // D3 blocker query: no newer voided contract unless a test says so.
                findFirst: jest.fn().mockResolvedValue(null),
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            service_record_case: {
                findFirst: jest.fn(),
                findMany: jest.fn().mockResolvedValue([]),
                update: jest.fn(),
            },
            service_record_day: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
            area: {
                findFirst: jest.fn().mockResolvedValue({ id: "incheon" }),
            },
            $queryRaw: jest.fn().mockResolvedValue([
                { id: 9 },
                { id: 10 },
                { id: 11 },
                { id: 12 },
            ]),
            $transaction: jest.fn(),
        };
        prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
        return prisma;
    };

    const createMockTriggerService = () => ({
        ensureDefaultRulesForBranch: jest.fn().mockResolvedValue(undefined),
        syncClientRulesForClient: jest.fn().mockResolvedValue(undefined),
        syncEmployeeAssignmentRulesForClient: jest.fn().mockResolvedValue(undefined),
        syncEmployeeAssignmentRulesForSchedule: jest.fn().mockResolvedValue(undefined),
        cancelPendingJobsForClientDeletion: jest.fn().mockResolvedValue(undefined),
    });

    const createMockServiceRecordLinkService = () => ({
        observeAssignmentInTransaction: jest.fn().mockResolvedValue(false),
        recordClientTransitionInTransaction: jest.fn().mockResolvedValue(undefined),
        recheckClientRecovery: jest.fn().mockResolvedValue(undefined),
        scheduleForServiceStart: jest.fn().mockResolvedValue(undefined),
        revoke: jest.fn().mockResolvedValue(undefined),
    });

    const createMockMessageAutomationIntentService = (
        triggerService: ReturnType<typeof createMockTriggerService>,
        serviceRecordLinkService: ReturnType<typeof createMockServiceRecordLinkService>,
    ) => ({
        persistClientIntent: jest.fn().mockResolvedValue(undefined),
        persistScheduleIntent: jest.fn().mockResolvedValue(undefined),
        fulfillClientIntent: jest.fn().mockImplementation(async (params: {
            branchId: string;
            clientId: number;
            includePast: boolean;
            suppressGreeting: boolean;
        }) => {
            await triggerService.ensureDefaultRulesForBranch(params.branchId);
            await triggerService.syncClientRulesForClient(
                params.branchId,
                params.clientId,
                params.includePast,
                params.suppressGreeting,
            );
            return true;
        }),
        fulfillScheduleIntent: jest.fn().mockImplementation(async (params: {
            branchId: string;
            scheduleId: number;
            includePast: boolean;
        }) => {
            await triggerService.syncEmployeeAssignmentRulesForSchedule(
                params.branchId,
                params.scheduleId,
                params.includePast,
            );
            await serviceRecordLinkService.scheduleForServiceStart(params.scheduleId);
            return true;
        }),
    });

    const createMockServiceRecordLifecycleService = () => ({
        validatePeriodChange: jest.fn().mockResolvedValue(undefined),
        ensureAllForClient: jest.fn().mockResolvedValue([]),
        syncFinalizedPeriods: jest.fn().mockResolvedValue(undefined),
        recompute: jest.fn().mockResolvedValue(undefined),
        resolveCalendarBeforeTransaction: jest.fn().mockResolvedValue(undefined),
        markTerminated: jest.fn().mockResolvedValue(undefined),
    });

    const createMockSystemSettingService = () => ({
        getClientAutoRegistrationEnabled: jest.fn().mockResolvedValue(true),
        getGreetingOnAutoRegistrationEnabled: jest.fn().mockResolvedValue(false),
    });

    const createMockConfigService = () => ({
        get: jest.fn().mockReturnValue(undefined),
    });

    const createMockDocumentSnapshotService = () => ({
        bumpVersion: jest.fn().mockResolvedValue(undefined),
        bumpCompanyEpoch: jest.fn().mockResolvedValue(undefined),
    });

    const createMockLinkMirroredDocumentByPhoneUsecase = () => ({
        execute: jest.fn().mockResolvedValue("no_match"),
    });

    const createMockClientRepository = (): jest.Mocked<IClientRepository> => ({
        findServiceRecordAlertCandidates: jest.fn().mockResolvedValue([]),
        findById: jest.fn(),
        findByIdForUpdate: jest.fn(),
        findAll: jest.fn(),
        findAllPaginated: jest.fn(),
        findByIds: jest.fn(),
        findDashboardDueCandidates: jest.fn(),
        getListSummary: jest.fn(),
        create: jest.fn(),
        createWithInitialSchedule: jest.fn(),
        update: jest.fn(),
        updateServiceStatusIfCurrent: jest.fn().mockResolvedValue("updated"),
        updateIfTargetVersion: jest.fn(),
        delete: jest.fn(),
        findByStartDate: jest.fn(),
        findByEndDate: jest.fn(),
        findByCreatedDate: jest.fn(),
        findStartingWithinDays: jest.fn().mockResolvedValue([]),
        findEndingWithinDays: jest.fn().mockResolvedValue([]),
        findWithIncompleteContractsStartingWithinDays: jest.fn().mockResolvedValue([]),
        findWithoutContractSentStartingWithinDays: jest.fn().mockResolvedValue([]),
        findByPhone: jest.fn().mockResolvedValue(null),
        findPhoneMatches: jest.fn(async (branchId: string, phoneSuffixes: string[]) => {
            void branchId;
            void phoneSuffixes;
            return [];
        }),
        findNamesByIds: jest.fn().mockResolvedValue([]),
    });

    const createClientEntity = (): ClientEntity => new ClientEntity(
        1,
        "Test Client",
        "Test Address",
        "010-1234-5678",
        "A형",
        15,
        "100000",
        "50000",
        "50000",
        new Date("2024-01-01"),
        new Date("2024-06-01"),
        false,
        true,
        "900101",
        "pending",
        false,
        null,
        null, null, null, null, false, null, undefined,
        new Date("2024-01-01"),
    );

    const branchId = "org-1";

    const matchingContractDetail = (name = "Test Client", birthday = "1990-01-01") => ({
        id: "DOC-IDENTITY",
        recipients: [{ recipient_type: "05", name, sms: "01012345678" }],
        fields: [
            { id: "이용자 성명", value: name },
            { id: "이용자 생년월일", value: birthday },
            { id: "이용자 연락처", value: "01012345678" },
        ],
    });

    /** 계약-05: statuses a document may be in to be linked to a client automatically (spelled out on purpose). */
    const ELIGIBLE_LINK_STATUSES = [
        "002", "003", "010", "012", "020", "022", "030", "032", "041", "043",
        "050", "060", "062", "063", "064", "070", "072", "092",
        "040", "045", "071",
    ];
    /** The link write re-checks the status: an eligible code, or a reviewer-step temp save (001/06). */
    const ELIGIBLE_LINK_STATE = [{
        OR: [
            { statusType: { in: ELIGIBLE_LINK_STATUSES } },
            { statusType: { in: ["001", "01", "1", "doc_tempsave"] }, stepType: { in: ["06", "6"] } },
        ],
    }];

    /**
     * The client row as the phone-link transaction re-reads it under the client lock
     * (identity of the stored client, not of the caller's earlier snapshot).
     */
    const lockedClientRow = (
        client: Pick<ClientEntity, "phone" | "name" | "birthday">,
        overrides: Partial<{ phone: string | null; name: string | null; birthday: string | null }> = {},
    ) => ({
        phone: client.phone,
        name: client.name,
        birthday: client.birthday,
        ...overrides,
    });

    /** Public problem contract body carried by converted client pre-write throws. */
    const clientProblemResponse = (topCode: string, pointer: string, errorCode: string, detail: unknown) => ({
        code: topCode,
        params: {},
        outcome: "NOT_APPLIED",
        recovery: { action: "NONE", retry: { mode: "NEVER" } },
        errors: expect.arrayContaining([expect.objectContaining({
            pointer,
            code: errorCode,
            detail,
            location: "body",
        })]),
    });

    let service: ClientService;
    let createClientUsecase: ReturnType<typeof createMockCreateClientUsecase>;
    let updateClientUsecase: ReturnType<typeof createMockUpdateClientUsecase>;
    let findClientByIdUsecase: ReturnType<typeof createMockFindClientByIdUsecase>;
    let listClientsUsecase: ReturnType<typeof createMockListClientsUsecase>;
    let listClientsPaginatedUsecase: ReturnType<typeof createMockListClientsPaginatedUsecase>;
    let deleteClientUsecase: ReturnType<typeof createMockDeleteClientUsecase>;
    let prismaService: ReturnType<typeof createMockPrismaService>;
    let triggerService: ReturnType<typeof createMockTriggerService>;
    let messageAutomationIntentService: ReturnType<typeof createMockMessageAutomationIntentService>;
    let serviceRecordLinkService: ReturnType<typeof createMockServiceRecordLinkService>;
    let serviceRecordLifecycleService: ReturnType<typeof createMockServiceRecordLifecycleService>;
    let clientRepository: ReturnType<typeof createMockClientRepository>;
    let systemSettingService: ReturnType<typeof createMockSystemSettingService>;
    let configService: ReturnType<typeof createMockConfigService>;
    let documentSnapshotService: ReturnType<typeof createMockDocumentSnapshotService>;
    let linkMirroredDocumentByPhoneUsecase: ReturnType<typeof createMockLinkMirroredDocumentByPhoneUsecase>;
    let holidayCalendar: ReturnType<typeof createHolidayCalendarStub>;

    beforeEach(() => {
        createClientUsecase = createMockCreateClientUsecase();
        updateClientUsecase = createMockUpdateClientUsecase();
        findClientByIdUsecase = createMockFindClientByIdUsecase();
        listClientsUsecase = createMockListClientsUsecase();
        listClientsPaginatedUsecase = createMockListClientsPaginatedUsecase();
        deleteClientUsecase = createMockDeleteClientUsecase();
        prismaService = createMockPrismaService();
        triggerService = createMockTriggerService();
        serviceRecordLinkService = createMockServiceRecordLinkService();
        messageAutomationIntentService = createMockMessageAutomationIntentService(
            triggerService,
            serviceRecordLinkService,
        );
        serviceRecordLifecycleService = createMockServiceRecordLifecycleService();
        clientRepository = createMockClientRepository();
        systemSettingService = createMockSystemSettingService();
        configService = createMockConfigService();
        documentSnapshotService = createMockDocumentSnapshotService();
        linkMirroredDocumentByPhoneUsecase = createMockLinkMirroredDocumentByPhoneUsecase();
        holidayCalendar = createHolidayCalendarStub();

        service = new ClientService(
            createClientUsecase as unknown as CreateClientUsecase,
            findClientByIdUsecase as unknown as FindClientByIdUsecase,
            listClientsUsecase as unknown as ListClientsUsecase,
            listClientsPaginatedUsecase as unknown as ListClientsPaginatedUsecase,
            updateClientUsecase as unknown as UpdateClientUsecase,
            deleteClientUsecase as unknown as DeleteClientUsecase,
            prismaService as unknown as PrismaService,
            clientRepository,
            systemSettingService as unknown as SystemSettingService,
            documentSnapshotService as unknown as EformsignDocumentSnapshotService,
            messageAutomationIntentService as unknown as MessageAutomationIntentService,
            holidayCalendar, triggerService as unknown as MessageTriggerService,
            serviceRecordLinkService as unknown as ServiceRecordLinkService,
            serviceRecordLifecycleService as unknown as ServiceRecordLifecycleService,
            configService as unknown as ConfigService,
            linkMirroredDocumentByPhoneUsecase as unknown as LinkMirroredEformsignDocByPhoneUsecase,
        );
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    const expectNoDateWrites = () => {
        expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
        expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(prismaService.service_record_case.update.mock.calls.filter(([arg]) =>
            ["plannedSessions", "startDate", "endDate"].some((key) => key in arg.data),
        )).toEqual([]);
        expect(prismaService.service_record_day.updateMany).not.toHaveBeenCalled();
    };

    /** Wire the optional branch lock and live start-date change collaborator. */
    const createServiceWith = (options: {
        branchLock?: { runExclusive: jest.Mock };
        startDateChange?: { applyInTransaction: jest.Mock };
        clientNoteService?: ClientNoteService;
        agentAutomationRecordStore?: Pick<AgentAutomationRecordStoreService, "appendScheduleWriteFence">;
        previewTermination?: jest.Mock;
    } = {}, endDateChange?: ServiceRecordEndDateChangeService | { resolveInTransaction: jest.Mock; applyTrimInTransaction?: jest.Mock }) => new ClientService(
        createClientUsecase as unknown as CreateClientUsecase,
        findClientByIdUsecase as unknown as FindClientByIdUsecase,
        listClientsUsecase as unknown as ListClientsUsecase,
        listClientsPaginatedUsecase as unknown as ListClientsPaginatedUsecase,
        updateClientUsecase as unknown as UpdateClientUsecase,
        deleteClientUsecase as unknown as DeleteClientUsecase,
        prismaService as unknown as PrismaService,
        clientRepository,
        systemSettingService as unknown as SystemSettingService,
        documentSnapshotService as unknown as EformsignDocumentSnapshotService,
        messageAutomationIntentService as unknown as MessageAutomationIntentService,
        holidayCalendar, triggerService as unknown as MessageTriggerService,
        serviceRecordLinkService as unknown as ServiceRecordLinkService,
        serviceRecordLifecycleService as unknown as ServiceRecordLifecycleService,
        configService as unknown as ConfigService,
        linkMirroredDocumentByPhoneUsecase as unknown as LinkMirroredEformsignDocByPhoneUsecase,
        undefined,
        options.agentAutomationRecordStore as AgentAutomationRecordStoreService | undefined,
        options.branchLock as never,
        options.startDateChange as unknown as ServiceRecordStartDateChangeService,
        options.clientNoteService,
        undefined,
        endDateChange as unknown as ServiceRecordEndDateChangeService,
        options.previewTermination
            ? { previewTermination: options.previewTermination } as unknown as ClientEndDateChangeService
            : undefined,
    );

    const arrangeTermination = (before = createClientEntity()) => {
        let stored = before;
        const audit = {
            create: jest.fn(async ({ data }) => ({ ...data, id: "request-1" })),
            findFirst: jest.fn(),
        };
        const jobs = { findMany: jest.fn().mockResolvedValue([]), updateManyAndReturn: jest.fn().mockResolvedValue([]) };
        const babies = { findMany: jest.fn().mockResolvedValue([]) };
        const owners = { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn() };
        const tokens = {
            updateMany: jest.fn(),
            findMany: jest.fn().mockResolvedValue([]),
        };
        const tx = Object.assign(prismaService, {
            admin_audit_event: audit,
            message_trigger_job: jobs,
            client_baby: babies,
            service_record_baby_assignment: owners,
            service_record_token: tokens,
        });
        const db = tx as unknown as Prisma.TransactionClient;
        findClientByIdUsecase.execute.mockImplementation(async () => stored);
        clientRepository.findByIdForUpdate.mockImplementation(async () => stored);
        prismaService.client.findFirst.mockImplementation(async () => stored);
        prismaService.client.updateMany.mockImplementation(async ({ data }) => {
            const definedData = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
            stored = Object.assign(createClientEntity(), stored, definedData);
            return { count: 1 };
        });
        prismaService.employee_schedule.findFirst.mockResolvedValue(null);
        prismaService.employee_schedule.updateMany.mockResolvedValue({ count: 0 });
        return { db, audit, jobs, babies, owners, tokens, storedClient: () => stored };
    };

    // ============================================
    // checkPhoneExists
    // ============================================
    describe("checkPhoneExists", () => {
        it("should check duplicate phones through the client repository only", async () => {
            const client = createClientEntity();
            clientRepository.findByPhone.mockResolvedValue(client);

            const result = await service.checkPhoneExists(branchId, "010-1234-5678");

            expect(result).toBe(true);
            expect(clientRepository.findByPhone).toHaveBeenCalledWith(branchId, "01012345678");
        });

        it("should return false without querying when the phone is invalid", async () => {
            const result = await service.checkPhoneExists(branchId, "1234");

            expect(result).toBe(false);
            expect(clientRepository.findByPhone).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // create
    // ============================================
    describe("create", () => {
        it("rejects malformed phone before settings, repository, or automation work", async () => {
            await expect(service.create(branchId, {
                name: "Malformed",
                phone: "not-a-phone",
                careCenter: false,
                voucherClient: false,
                breastPump: false,
            })).rejects.toMatchObject({
                status: 400,
                response: clientProblemResponse("VALIDATION_FAILED", "/phone", "INVALID_FORMAT", "연락처가 올바른 국내 전화번호 형식이 아닙니다."),
            });

            expect(systemSettingService.getClientAutoRegistrationEnabled).not.toHaveBeenCalled();
            expect(clientRepository.findByPhone).not.toHaveBeenCalled();
            expect(createClientUsecase.execute).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });

        describe("status chosen at creation", () => {
            const baseParams = {
                name: "Status Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: false,
                breastPump: false,
            };

            it.each(["waiting", "active", "completed"])("refuses %s without both service dates before any write", async (serviceStatus) => {
                await expect(service.create(branchId, { ...baseParams, serviceStatus, startDate: "2026-11-02" }))
                    .rejects.toMatchObject({ status: 400 });
                expect(createClientUsecase.execute).not.toHaveBeenCalled();
            });

            const confirmationWritten = () => createClientUsecase.execute.mock.calls[0]![1].bookingConfirmedAt;

            it.each(["waiting", "active", "completed"])("confirms the booking in the create transaction for a %s client", async (serviceStatus) => {
                const created = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(created);
                const confirmBooking = jest.spyOn(service, "confirmBooking");

                await expect(service.create(branchId, {
                    ...baseParams, serviceStatus, startDate: "2026-11-02", endDate: "2026-11-13",
                })).resolves.toBe(created);

                expect(confirmationWritten()).toBeInstanceOf(Date);
                expect(confirmBooking).not.toHaveBeenCalled();
            });

            it.each(["pre_booking", undefined])("does not confirm a %s client", async (serviceStatus) => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, { ...baseParams, serviceStatus });

                expect(confirmationWritten()).toBeNull();
            });

            it("W5 refuses a terminated create before reusing a duplicate phone", async () => {
                clientRepository.findByPhone.mockResolvedValue(createClientEntity());

                await expect(service.create(branchId, {
                    ...baseParams, serviceStatus: "terminated", reuseExistingClient: true, smsAutomationEnabled: false,
                })).rejects.toMatchObject({
                    response: { code: "CLIENT_SERVICE_STATUS_INVALID", reason: "terminated_on_create" },
                });
                expect(clientRepository.findByPhone).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(createClientUsecase.execute).not.toHaveBeenCalled();
            });

            it("does not confirm a contract auto-registration that sends waiting", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, {
                    ...baseParams, serviceStatus: "waiting", startDate: "2026-11-02", endDate: "2026-11-13",
                    source: "contract_auto_registration",
                });

                expect(confirmationWritten()).toBeNull();
            });
        });

        describe("smsAutomationEnabled persistence", () => {
            const baseParams = {
                name: "Automation Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            };
            const persistedFlag = () => createClientUsecase.execute.mock.calls[0]![1].smsAutomationEnabled;

            it("persists false when applyMessageAutomation is false and keeps the intent gating", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, { ...baseParams, applyMessageAutomation: false });

                expect(persistedFlag()).toBe(false);
                expect(messageAutomationIntentService.persistClientIntent).not.toHaveBeenCalled();
            });

            it("defaults to true when neither field is supplied", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, baseParams);

                expect(persistedFlag()).toBe(true);
            });

            it("lets an explicit smsAutomationEnabled win over applyMessageAutomation", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, {
                    ...baseParams,
                    applyMessageAutomation: true,
                    smsAutomationEnabled: false,
                });

                expect(persistedFlag()).toBe(false);
                // Intent gating still follows applyMessageAutomation.
                expect(messageAutomationIntentService.persistClientIntent).toHaveBeenCalled();
            });

            it("persists the explicit flag on the initial-schedule create path too", async () => {
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: createClientEntity(),
                    scheduleId: 42,
                });

                await service.create(branchId, {
                    ...baseParams,
                    primaryEmployeeId: 7,
                    applyMessageAutomation: false,
                    smsAutomationEnabled: true,
                });

                expect(createClientUsecase.executeWithInitialSchedule.mock.calls[0]![1].smsAutomationEnabled).toBe(true);
            });

            it("changes a reused client's flag only when it is explicitly provided", async () => {
                const reused = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(reused);

                await service.create(branchId, { ...baseParams, reuseExistingClient: true, applyMessageAutomation: false });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(reused.smsAutomationEnabled).toBe(true);

                await service.create(branchId, { ...baseParams, reuseExistingClient: true, smsAutomationEnabled: false });
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: reused.id, branchId },
                    data: { smsAutomationEnabled: false },
                });
                expect(reused.smsAutomationEnabled).toBe(false);
            });
        });

        describe("service-day flags on a reused client", () => {
            const baseParams = {
                name: "Service Day Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            };

            it("applies an explicit true to a client stored false in one update", async () => {
                const reused = createClientEntity();
                reused.allowSaturdayService = false;
                clientRepository.findByPhone.mockResolvedValue(reused);

                const result = await service.create(branchId, {
                    ...baseParams, reuseExistingClient: true, allowSaturdayService: true,
                });

                const dayUpdates = prismaService.client.updateMany.mock.calls
                    .filter(([arg]) => "allowSaturdayService" in arg.data);
                expect(dayUpdates).toHaveLength(1);
                expect(dayUpdates[0]![0]).toEqual({
                    where: { id: reused.id, branchId },
                    data: { allowSaturdayService: true },
                });
                expect(result.allowSaturdayService).toBe(true);
            });

            it("applies an explicit false to a client stored true, touching only supplied flags", async () => {
                const reused = createClientEntity();
                reused.allowSaturdayService = true;
                reused.allowSundayService = true;
                reused.allowHolidayService = true;
                clientRepository.findByPhone.mockResolvedValue(reused);

                const result = await service.create(branchId, {
                    ...baseParams, reuseExistingClient: true, allowSaturdayService: false, allowHolidayService: false,
                });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: reused.id, branchId },
                    data: { allowSaturdayService: false, allowHolidayService: false },
                });
                expect(result.allowSaturdayService).toBe(false);
                expect(result.allowHolidayService).toBe(false);
                expect(result.allowSundayService).toBe(true);
            });

            it("leaves stored flags untouched when the flags are omitted", async () => {
                const reused = createClientEntity();
                reused.allowSaturdayService = true;
                reused.allowSundayService = false;
                reused.allowHolidayService = true;
                clientRepository.findByPhone.mockResolvedValue(reused);

                const result = await service.create(branchId, { ...baseParams, reuseExistingClient: true });

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(result.allowSaturdayService).toBe(true);
                expect(result.allowSundayService).toBe(false);
                expect(result.allowHolidayService).toBe(true);
            });

            it("treats null flags like omitted ones and never writes null", async () => {
                const reused = createClientEntity();
                reused.allowSaturdayService = true;
                reused.allowSundayService = false;
                reused.allowHolidayService = true;
                clientRepository.findByPhone.mockResolvedValue(reused);

                const result = await service.create(branchId, {
                    ...baseParams,
                    reuseExistingClient: true,
                    allowSaturdayService: null,
                    allowSundayService: null,
                    allowHolidayService: null,
                } as unknown as Parameters<typeof service.create>[1]);

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(result.allowSaturdayService).toBe(true);
                expect(result.allowSundayService).toBe(false);
                expect(result.allowHolidayService).toBe(true);
            });

            it("writes only the boolean flag when another flag is null", async () => {
                const reused = createClientEntity();
                reused.allowSaturdayService = true;
                reused.allowHolidayService = true;
                clientRepository.findByPhone.mockResolvedValue(reused);

                const result = await service.create(branchId, {
                    ...baseParams,
                    reuseExistingClient: true,
                    allowSaturdayService: null,
                    allowHolidayService: false,
                } as unknown as Parameters<typeof service.create>[1]);

                const dayUpdates = prismaService.client.updateMany.mock.calls
                    .filter(([arg]) => "allowHolidayService" in arg.data || "allowSaturdayService" in arg.data);
                expect(dayUpdates).toHaveLength(1);
                expect(dayUpdates[0]![0]).toEqual({
                    where: { id: reused.id, branchId },
                    data: { allowHolidayService: false },
                });
                expect(result.allowSaturdayService).toBe(true);
                expect(result.allowHolidayService).toBe(false);
            });

            it("persists false for a new client created with the flags omitted", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());

                await service.create(branchId, baseParams);

                const persisted = createClientUsecase.execute.mock.calls[0]![1];
                expect(persisted.allowSaturdayService).toBe(false);
                expect(persisted.allowSundayService).toBe(false);
                expect(persisted.allowHolidayService).toBe(false);
            });

            describe("confirmed start-date changes", () => {
            const setup = (mode: StartDateChangeMode = "MOVE") => {
                const client = createClientEntity();
                client.startDate = new Date("2026-12-14T00:00:00Z");
                client.endDate = new Date("2026-12-28T00:00:00Z");
                client.duration = 10;
                findClientByIdUsecase.execute.mockResolvedValue(client);
                const decision = { mode, previousStartDate: client.startDate, recordedSessionCount: mode === "CONFIRM_STARTED" ? 0 : 3 };
                serviceRecordLifecycleService.validatePeriodChange.mockResolvedValue(decision);
                const startChange = { applyInTransaction: jest.fn().mockResolvedValue({ restoreRequiredSessionCount: 10 }) };
                const withStartChange = createServiceWith({ startDateChange: startChange });
                const patch = { startDate: "2026-12-21", endDate: "2026-12-31", startDateChangeMode: mode, actorUserId: "actor-id" };
                return { client, decision, startChange, withStartChange, patch };
            };

            it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as const)("rejects %s before any writes when the start-date change service is missing", async (mode) => {
                const w = setup(mode);
                const withoutStartChange = createServiceWith();

                await expect(withoutStartChange.update(branchId, 1, w.patch)).rejects.toMatchObject({
                    status: 500,
                    response: { code: "INTERNAL_ERROR" },
                });
                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({
                    clientId: 1, startDate: new Date("2026-12-21T00:00:00Z"), startDateChangeMode: mode,
                }), prismaService);
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(w.startChange.applyInTransaction).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            });

            it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as const)("saves %s after the client write and before ensureAllForClient, skipping flag realignment", async (mode) => {
                const w = setup(mode);
                await w.withStartChange.update(branchId, 1, { ...w.patch, allowSaturdayService: true });
                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({
                    clientId: 1, startDate: new Date("2026-12-21T00:00:00Z"), startDateChangeMode: mode,
                }), prismaService);
                expect(w.startChange.applyInTransaction).toHaveBeenCalledWith(prismaService, {
                    branchId, clientId: 1, decision: w.decision, newStartDate: new Date("2026-12-21T00:00:00Z"),
                    datePolicy: "slide", actorUserId: "actor-id", calendar: expect.anything(),
                    previousServiceDays: {
                        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
                    },
                });
                expect(prismaService.client.updateMany.mock.invocationCallOrder[0])
                    .toBeLessThan(w.startChange.applyInTransaction.mock.invocationCallOrder[0]!);
                expect(w.startChange.applyInTransaction.mock.invocationCallOrder[0])
                    .toBeLessThan(serviceRecordLifecycleService.ensureAllForClient.mock.invocationCallOrder[0]!);
                expectNoDateWrites();
            });

            it.each([
                { primaryEmployeeId: 9 }, { secondaryEmployeeId: 8 },
            ])("refuses a simultaneous actual assignment change (%s) before any writes", async (employeePatch) => {
                const w = setup();
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 100, primaryEmployeeId: 7, secondaryEmployeeId: null,
                });
                await expect(w.withStartChange.update(branchId, 1, { ...w.patch, ...employeePatch })).rejects.toMatchObject({
                    response: { scheduleCode: "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE" },
                });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(w.startChange.applyInTransaction).not.toHaveBeenCalled();
            });

            it("allows resubmitting the same employees with a mode", async () => {
                const w = setup();
                prismaService.employee_schedule.findFirst.mockResolvedValue({ id: 100, primaryEmployeeId: 7, secondaryEmployeeId: null });
                await w.withStartChange.update(branchId, 1, { ...w.patch, primaryEmployeeId: 7, secondaryEmployeeId: null });
                expect(w.startChange.applyInTransaction).toHaveBeenCalledTimes(1);
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            });

            it("does not apply a mode when the lifecycle returned no locked-start decision", async () => {
                const w = setup();
                serviceRecordLifecycleService.validatePeriodChange.mockResolvedValue(null);
                await w.withStartChange.update(branchId, 1, { ...w.patch, allowSaturdayService: true });
                expect(w.startChange.applyInTransaction).not.toHaveBeenCalled();
                expectNoDateWrites();
            });

            it.each([7, 10])("restores legacy N only if ensureAllForClient changed it to %s", async (syncedN) => {
                const w = setup();
                serviceRecordLifecycleService.ensureAllForClient.mockResolvedValue([{ id: "case-1", requiredSessionCount: syncedN }]);
                const { recompute } = serviceRecordLifecycleService;
                const { update: updateCase } = prismaService.service_record_case;
                await w.withStartChange.update(branchId, 1, w.patch);
                if (syncedN !== 10) {
                    expect(updateCase).toHaveBeenCalledWith({ where: { id: "case-1", branchId }, data: { requiredSessionCount: 10 } });
                    expect(recompute).toHaveBeenCalledWith("case-1", prismaService, expect.anything(), expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
                } else {
                    expect(updateCase).not.toHaveBeenCalled();
                    expect(recompute).not.toHaveBeenCalled();
                }
            });

            it("restores each sibling's own required session count after start-date synchronization", async () => {
                const w = setup();
                const restoreByCase = new Map([
                    ["case-1", 10],
                    ["case-2", 12],
                    ["case-3", 7],
                ]);
                serviceRecordLifecycleService.validatePeriodChange.mockResolvedValue({
                    ...w.decision,
                    cases: [...restoreByCase.keys()].map((caseId) => ({
                        caseId,
                        previousStartDate: w.decision.previousStartDate,
                        recordedSessionCount: w.decision.recordedSessionCount,
                    })),
                });
                w.startChange.applyInTransaction.mockResolvedValue({ restoreRequiredSessionCount: null, restoreByCase });
                serviceRecordLifecycleService.ensureAllForClient.mockResolvedValue([
                    { id: "case-2", requiredSessionCount: 7 },
                    { id: "case-3", requiredSessionCount: 7 },
                    { id: "case-1", requiredSessionCount: 7 },
                ]);

                await w.withStartChange.update(branchId, w.client.id, w.patch);

                const { update: updateCase } = prismaService.service_record_case;
                expect(updateCase).toHaveBeenCalledTimes(2);
                expect(updateCase).toHaveBeenCalledWith({ where: { id: "case-1", branchId }, data: { requiredSessionCount: 10 } });
                expect(updateCase).toHaveBeenCalledWith({ where: { id: "case-2", branchId }, data: { requiredSessionCount: 12 } });
                const { recompute } = serviceRecordLifecycleService;
                expect(recompute).toHaveBeenCalledTimes(2);
                expect(recompute).toHaveBeenCalledWith("case-1", prismaService, expect.anything(), expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
                expect(recompute).toHaveBeenCalledWith("case-2", prismaService, expect.anything(), expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
            });

            it("propagates archive/apply failure and never runs lifecycle synchronization afterward", async () => {
                const w = setup();
                const failure = new Error("archive insert failed");
                w.startChange.applyInTransaction.mockRejectedValue(failure);
                await expect(w.withStartChange.update(branchId, 1, w.patch)).rejects.toBe(failure);
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            });
        });

        describe("saving service-day flags without re-laying sessions", () => {
                const reusedClient = (saturday: boolean) => {
                    const reused = createClientEntity();
                    reused.allowSaturdayService = saturday;
                    clientRepository.findByPhone.mockResolvedValue(reused);
                    return reused;
                };

                it("writes changed flags in one locked transaction without realignment", async () => {
                    const reused = reusedClient(false);

                    await createServiceWith().create(branchId, {
                        ...baseParams, reuseExistingClient: true, allowSaturdayService: true,
                    });

                    const transactionsBefore = prismaService.$transaction.mock.calls.length;
                    expect(transactionsBefore).toBeGreaterThanOrEqual(1);
                    const flagWrite = prismaService.client.updateMany.mock.calls
                        .findIndex(([arg]) => "allowSaturdayService" in arg.data);
                    const flagWriteOrder = prismaService.client.updateMany.mock.invocationCallOrder[flagWrite]!;
                    // The client row is locked (FOR UPDATE) before the flag write.
                    expect(prismaService.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(flagWriteOrder);
                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { id: reused.id, branchId },
                        data: { allowSaturdayService: true },
                    });
                    expect(reused.allowSaturdayService).toBe(true);
                    expectNoDateWrites();
                });

                it("runs under the message-automation branch lock when one is wired", async () => {
                    const branchLock = {
                        runExclusive: jest.fn(async (_branch: string, work: (tx: unknown) => Promise<void>) => work(prismaService)),
                    };
                    reusedClient(false);

                    await createServiceWith({ branchLock }).create(branchId, {
                        ...baseParams, reuseExistingClient: true, allowSaturdayService: true,
                    });

                    expect(branchLock.runExclusive).toHaveBeenCalledWith(branchId, expect.any(Function));
                    expectNoDateWrites();
                });

                it("writes the supplied flag even when the locked row already has it", async () => {
                    reusedClient(false);
                    // Another writer already turned Saturday on while this request was in flight.
                    prismaService.client.findUnique.mockResolvedValue({
                        branchId, allowSaturdayService: true, allowSundayService: false, allowHolidayService: false,
                    });

                    await createServiceWith().create(branchId, {
                        ...baseParams, reuseExistingClient: true, allowSaturdayService: true,
                    });

                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { id: 1, branchId },
                        data: { allowSaturdayService: true },
                    });
                    expectNoDateWrites();
                });

                it("does not touch the re-lay when the flags are omitted", async () => {
                    reusedClient(true);

                    await createServiceWith().create(branchId, {
                        ...baseParams, reuseExistingClient: true,
                    });

                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expectNoDateWrites();
                });

                it("keeps an existing planned period and sessions when reused flags change", async () => {
                    const reused = reusedClient(false);
                    const dbDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
                    const row = {
                        id: reused.id,
                        branchId,
                        startDate: dbDate("2024-05-13"),
                        endDate: dbDate("2024-05-16"),
                        allowSaturdayService: false,
                        allowSundayService: false,
                        allowHolidayService: false,
                    };
                    prismaService.client.findUnique.mockImplementation(async () => ({ ...row }));
                    prismaService.client.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
                        Object.assign(row, data);
                        return { count: 1 };
                    });
                    const plannedSessions = ["2024-05-13", "2024-05-14"].map((serviceDate, index) => ({
                        sessionIndex: index + 1,
                        serviceDate,
                        originalDate: serviceDate,
                        assignmentId: "a-1",
                        scheduleId: 11,
                        employeeId: 7,
                        provenanceVersion: "1",
                    }));
                    const caseUpdate = jest.fn().mockResolvedValue({});
                    const tokenUpdate = jest.fn().mockResolvedValue({ count: 1 });
                    // A case exists, so the write-set lock must find exactly that one row.
                    prismaService.$queryRaw.mockResolvedValue([{ id: "case-1" }]);
                    const dayUpdate = jest.fn();
                    const assignmentUpdate = jest.fn();
                    Object.assign(prismaService, {
                        service_record_case: {
                            findMany: jest.fn().mockResolvedValue([]),
                            findUnique: jest.fn().mockResolvedValue({
                                id: "case-1",
                                branchId,
                                clientId: reused.id,
                                status: "IN_PROGRESS",
                                startDate: dbDate("2024-05-13"),
                                endDate: dbDate("2024-05-16"),
                                requiredSessionCount: 2,
                                plannedSessions,
                                version: 1,
                            }),
                            update: caseUpdate,
                        },
                        service_record_day: { findMany: jest.fn().mockResolvedValue([]), updateMany: dayUpdate },
                        service_record_assignment: { updateMany: assignmentUpdate },
                        service_record_token: { updateMany: tokenUpdate },
                    });

                    await createServiceWith().create(branchId, {
                        ...baseParams, reuseExistingClient: true, allowSaturdayService: true,
                    });

                    expectNoDateWrites();
                    expect(caseUpdate).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { id: reused.id, branchId },
                        data: { allowSaturdayService: true },
                    });
                    expect(row.allowSaturdayService).toBe(true);
                    expect(row.endDate).toEqual(dbDate("2024-05-16"));
                    expect(tokenUpdate).not.toHaveBeenCalled();
                    expect(dayUpdate).not.toHaveBeenCalled();
                    expect(assignmentUpdate).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                });
            });
        });

        it("allows an explicit null phone clear on create", async () => {
            const client = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(client);

            await expect(service.create(branchId, {
                name: "No Phone",
                phone: null,
                careCenter: false,
                voucherClient: false,
                breastPump: false,
                applyMessageAutomation: false,
            })).resolves.toBe(client);
            expect(createClientUsecase.execute).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ phone: null }),
                expect.anything(),
                KR_BUILTIN_CALENDAR,
            );
        });

        describe("service-period duration", () => {
            // 2026-08-25 → 2026-09-14 is 15 Korean business days.
            const servicePeriod = { startDate: "2026-08-25", endDate: "2026-09-14" };
            const baseParams = {
                name: "Duration Client",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                applyMessageAutomation: false,
            };

            function createdDuration() {
                return createClientUsecase.execute.mock.calls[0]![1].duration;
            }

            it("derives the duration when the caller sends an explicit null alongside a complete service period", async () => {
                // A create has no prior value to clear, so a null duration is
                // the same "no opinion" the omitted case expresses. The client
                // form always sends null, so rejecting it blocked every
                // registration that carried both dates without a 서비스 기간.
                const client = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(client);

                await expect(service.create(branchId, {
                    ...baseParams,
                    ...servicePeriod,
                    duration: null,
                })).resolves.toBe(client);

                expect(createdDuration()).toBe(15);
            });

            it("derives the duration from the branch calendar, loaded fresh", async () => {
                // The branch adds 2026-08-26 off, so the same period holds 14 sessions, not 15.
                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar2026(["2026-08-26"]));
                const client = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(client);

                await service.create(branchId, { ...baseParams, ...servicePeriod, duration: null });

                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
                expect(createdDuration()).toBe(14);
            });

            it("derives the duration when the caller omits it entirely", async () => {
                const client = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(client);

                await service.create(branchId, { ...baseParams, ...servicePeriod });

                expect(createdDuration()).toBe(15);
            });

            it("keeps a supplied duration that fits inside the business-day count", async () => {
                const client = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(client);

                await service.create(branchId, { ...baseParams, ...servicePeriod, duration: 10 });

                expect(createdDuration()).toBe(10);
            });

            it("preserves a confirmed weekend-service duration and dates on create", async () => {
                createClientUsecase.execute.mockResolvedValue(createClientEntity());
                await service.create(branchId, {
                    ...baseParams, startDate: "2026-08-26", endDate: "2026-09-14",
                    duration: 15, allowBusinessDayMismatch: true,
                });
                expect(createClientUsecase.execute).toHaveBeenCalledWith(branchId, expect.objectContaining({
                    duration: 15, startDate: new Date("2026-08-26"), endDate: new Date("2026-09-14"),
                    allowBusinessDayMismatch: true,
                }), expect.anything(), KR_BUILTIN_CALENDAR);
            });

            it("still rejects a supplied duration that exceeds the business-day count", async () => {
                await expect(service.create(branchId, {
                    ...baseParams,
                    ...servicePeriod,
                    duration: 16,
                })).rejects.toMatchObject({
                    status: 400,
                    response: clientProblemResponse("CLIENT_DURATION_OUT_OF_RANGE", "/duration", "OUT_OF_RANGE", "서비스 기간은 1일 이상 15일 이하여야 합니다. (시작일~종료일 영업일 기준)"),
                });

                expect(createClientUsecase.execute).not.toHaveBeenCalled();
            });

            describe("per-client service days", () => {
                // 2026-12-14 is a Monday: 10 sessions end 12-28 on weekdays, 12-24 with Saturday service.
                const saturdayPeriod = { startDate: "2026-12-14", endDate: "2026-12-24" };

                it("counts a Saturday toward the derived duration only when the client allows it", async () => {
                    createClientUsecase.execute.mockResolvedValue(createClientEntity());

                    await service.create(branchId, { ...baseParams, ...saturdayPeriod, allowSaturdayService: true });
                    expect(createdDuration()).toBe(10);

                    createClientUsecase.execute.mockClear();
                    await service.create(branchId, { ...baseParams, ...saturdayPeriod });
                    expect(createdDuration()).toBe(9);
                });

                it("rejects 10 sessions over the Saturday-inclusive period when Saturday service is off", async () => {
                    await expect(service.create(branchId, {
                        ...baseParams, ...saturdayPeriod, duration: 10,
                    })).rejects.toMatchObject({ status: 400 });
                    expect(createClientUsecase.execute).not.toHaveBeenCalled();
                });

                it("passes the flags to the create usecase, defaulting each to false, and keeps the plain branch calendar", async () => {
                    createClientUsecase.execute.mockResolvedValue(createClientEntity());

                    await service.create(branchId, { ...baseParams, ...saturdayPeriod, allowSundayService: true });

                    expect(createClientUsecase.execute).toHaveBeenCalledWith(branchId, expect.objectContaining({
                        allowSaturdayService: false,
                        allowSundayService: true,
                        allowHolidayService: false,
                    }), expect.anything(), KR_BUILTIN_CALENDAR);
                });
            });

            it("leaves the duration null when no service period was submitted", async () => {
                const client = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(client);

                await service.create(branchId, { ...baseParams, duration: null });

                expect(createdDuration()).toBeNull();
            });
        });

        describe("given valid client data with primary employee", () => {
            it("should create the client and employee schedule atomically", async () => {
                // Arrange
                const mockClient = createClientEntity();
                const mockSchedule = { id: 10, clientId: 1 };
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: mockClient,
                    scheduleId: mockSchedule.id,
                });

                const params = {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    address: "123 Main St",
                    phone: "010-1234-5678",
                    startDate: "2024-01-01",
                    endDate: "2024-06-01",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                };

                // Act
                const result = await service.create(branchId, params);

                // Assert
                expect(createClientUsecase.executeWithInitialSchedule).toHaveBeenCalledWith(
                    branchId,
                    expect.objectContaining({
                        name: "New Client",
                        address: "123 Main St",
                    }),
                    expect.objectContaining({
                        primaryEmployeeId: 5,
                        secondaryEmployeeId: null,
                        workAddress: "123 Main St",
                    }),
                    expect.anything(),
                    KR_BUILTIN_CALENDAR,
                    [],
                );
                expect(createClientUsecase.execute).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(10);
                expect(result).toBe(mockClient);
            });

            it("stores client and schedule recovery intents in the creation transaction", async () => {
                const mockClient = createClientEntity();
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: mockClient,
                    scheduleId: 10,
                });

                await service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                });

                expect(messageAutomationIntentService.persistClientIntent).toHaveBeenCalledWith(
                    prismaService,
                    expect.objectContaining({
                        branchId,
                        clientId: mockClient.id,
                        includePast: true,
                    }),
                );
                expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenCalledWith(
                    prismaService,
                    expect.objectContaining({
                        branchId,
                        clientId: mockClient.id,
                        scheduleId: 10,
                        includePast: true,
                    }),
                );
            });

            it("fails the registration transaction when its recovery intent cannot be stored", async () => {
                const mockClient = createClientEntity();
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: mockClient,
                    scheduleId: 10,
                });
                messageAutomationIntentService.persistScheduleIntent.mockRejectedValue(
                    new Error("intent storage failed"),
                );

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toThrow("intent storage failed");

                expect(messageAutomationIntentService.fulfillClientIntent).not.toHaveBeenCalled();
                expect(messageAutomationIntentService.fulfillScheduleIntent).not.toHaveBeenCalled();
            });
        });

        describe("given valid client data without primary employee", () => {
            it("should create client and skip employee_schedule creation", async () => {
                // Arrange
                const mockClient = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(mockClient);

                const params = {
                    name: "New Client",
                    address: "123 Main St",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                };

                // Act
                const result = await service.create(branchId, params);

                // Assert
                expect(createClientUsecase.execute).toHaveBeenCalledWith(
                    branchId,
                    expect.objectContaining({
                        name: "New Client",
                        address: "123 Main St",
                    }),
                    expect.anything(),
                    KR_BUILTIN_CALENDAR,
                );
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(result).toBe(mockClient);
            });
        });

        it("should allow an areaId when the area belongs to the branch", async () => {
            // Arrange
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);

            const params = {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: null,
                voucherClient: true,
                breastPump: false,
                areaId: "incheon",
            };

            // Act
            await service.create(branchId, params);

            // Assert
            expect(prismaService.area.findFirst).toHaveBeenCalledWith({
                where: {
                    id: "incheon",
                    OR: [{ branchId }, { branchId: null }],
                },
                select: { id: true },
            });
            expect(createClientUsecase.execute).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({
                    areaId: "incheon",
                    careCenter: null,
                }),
                expect.anything(),
                KR_BUILTIN_CALENDAR,
            );
        });

        it("calls ensureDefaultRulesForBranch then syncClientRulesForClient with suppressGreeting=false by default", async () => {
            // Arrange
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);

            const params = {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            };

            // Act
            await service.create(branchId, params);

            // Assert
            expect(triggerService.ensureDefaultRulesForBranch).toHaveBeenCalledWith(branchId);
            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
                branchId,
                mockClient.id,
                true,
                false,
            );
        });

        const phoneLinkQueries = () =>
            prismaService.$queryRaw.mock.calls.map(([query]) => query as Prisma.Sql);
        const phoneLinkQueryKind = (query: { sql: string }) => {
            if (query.sql.includes("UNION")) return "owners";
            if (query.sql.includes("FROM client") && query.sql.includes("FOR UPDATE")) return "client-lock";
            if (query.sql.includes("eformsign_doc AS doc") && query.sql.includes("FOR UPDATE")) return "document-lock";
            return "other";
        };

        it.each([false, true])("saves without linking a different-name contract through create (reuse=%s)", async (reuse) => {
            const mockClient = createClientEntity();
            if (reuse) clientRepository.findByPhone.mockResolvedValue(mockClient);
            else createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany
                .mockResolvedValueOnce([{
                    id: 11,
                    documentId: "DOC-DIFFERENT-NAME",
                    clientId: null,
                    branchId,
                    customerPhone: "01012345678",
                    detailPayload: matchingContractDetail("Other Client"),
                }])
                .mockResolvedValue([]);

            await expect(service.create(branchId, {
                name: "Test Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                reuseExistingClient: reuse,
            })).resolves.toBe(mockClient);

            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
            expect(mockClient.eDocId).toBeNull();
            expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalled();
        });

        it("links every matching contract by normalized phone after manual client creation", async () => {
            const branchId = "11111111-1111-1111-1111-111111111111";
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 2 });
            prismaService.client.findUnique.mockResolvedValue(lockedClientRow(mockClient));
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                {
                    id: 11,
                    documentId: "DOC-LATEST",
                    clientId: null,
                    branchId: null,
                    statusType: "060",
                    voidedAt: null,
                    detailPayload: matchingContractDetail(),
                    stepRecipientSms: "고객 010-1234-5678",
                },
                {
                    id: 10,
                    documentId: "DOC-OLDER",
                    clientId: null,
                    branchId,
                    statusType: "060",
                    voidedAt: null,
                    detailPayload: matchingContractDetail(),
                    stepRecipientSms: "연락처 +82 10 1234 5678",
                },
                {
                    id: 9,
                    documentId: "DOC-OTHER",
                    clientId: null,
                    branchId: null,
                    stepRecipientSms: "010-9999-5678",
                },
            ]);
            prismaService.client.findMany.mockResolvedValue([{
                id: mockClient.id,
                branchId,
                phone: mockClient.phone,
            }]);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledWith({
                where: {
                    serviceRecordCaseId: null,
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                    syncStatus: "ready",
                    detailSourceUpdatedDate: { not: null },
                    detailSyncedAt: { not: null },
                    OR: [
                        { customerPhone: "01012345678" },
                        {
                            customerPhone: null,
                            stepRecipientSms: { contains: "5678" },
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
                                { documentKind: "contract" },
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
                    stepType: true,
                    stepRecipientSms: true,
                    customerPhone: true,
                    detailPayload: true,
                    detailSourceUpdatedDate: true,
                    detailSyncedAt: true,
                    statusType: true,
                    voidedAt: true,
                },
            });
            expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledWith({
                where: {
                    id: { in: [11, 10] },
                    permanentPurgeRequestedAt: null,
                    AND: ELIGIBLE_LINK_STATE,
                    syncStatus: "ready",
                    detailSourceUpdatedDate: { not: null },
                    detailSyncedAt: { not: null },
                    OR: [
                        { branchId },
                        { branchId: null, clientId: null },
                    ],
                },
                data: {
                    branchId,
                    clientId: mockClient.id,
                    documentKind: "contract",
                },
            });
            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: {
                    id: mockClient.id,
                    branchId,
                },
                data: { eDocId: "DOC-LATEST" },
            });
            expect(mockClient.eDocId).toBe("DOC-LATEST");
            const lockQuery = phoneLinkQueries().find((query) => phoneLinkQueryKind(query) === "document-lock")!;
            expect(lockQuery.sql).toContain("ORDER BY doc.id");
            expect(lockQuery.strings.join(" ")).toMatch(/doc\.branch_id\s*=\s*::uuid/);
            expect(lockQuery.text).toMatch(/\$\d+::uuid/);
            expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
            expect(documentSnapshotService.bumpCompanyEpoch).toHaveBeenCalledTimes(1);
        });

        describe("phone-link lock order (client rows before document rows)", () => {
            const CREATE_DTO = {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            };

            /** Both documents are unowned; other clients may retain stale pointers. */
            const arrangeCandidates = () => {
                const mockClient = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(mockClient);
                prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 2 });
                prismaService.client.findUnique.mockResolvedValue(lockedClientRow(mockClient));
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    {
                        id: 11,
                        documentId: "DOC-LATEST",
                        clientId: null,
                        branchId: null,
                        statusType: "060",
                        createdDate: new Date("2026-09-02T00:00:00Z"),
                        voidedAt: null,
                        detailPayload: matchingContractDetail(),
                        stepRecipientSms: "고객 010-1234-5678",
                    },
                    {
                        id: 10,
                        documentId: "DOC-OLDER",
                        clientId: null,
                        branchId,
                        statusType: "060",
                        createdDate: new Date("2026-09-01T00:00:00Z"),
                        voidedAt: null,
                        detailPayload: matchingContractDetail(),
                        stepRecipientSms: "연락처 +82 10 1234 5678",
                    },
                ]);
                prismaService.client.findMany.mockResolvedValue([{
                    id: mockClient.id,
                    branchId,
                    phone: mockClient.phone,
                }]);
                return mockClient;
            };

            /** `owners` answers each owner/pointer read in order; the last answer repeats. */
            const arrangeQueries = (owners: number[][]) => {
                let ownerReads = 0;
                prismaService.$queryRaw.mockImplementation(async (query: { sql: string }) => {
                    switch (phoneLinkQueryKind(query)) {
                        case "owners": {
                            const answer = owners[Math.min(ownerReads, owners.length - 1)]!;
                            ownerReads += 1;
                            return answer.map((id) => ({ id }));
                        }
                        case "document-lock":
                            return [{ id: 10 }, { id: 11 }];
                        default:
                            return [];
                    }
                });
            };

            it("locks the target, every owner and every pointer client in id order before the documents", async () => {
                const mockClient = arrangeCandidates();
                // 99 and 55 retain pointers to unowned documents; the target is client 1.
                arrangeQueries([[99, 55]]);

                await service.create(branchId, CREATE_DTO);

                const queries = phoneLinkQueries();
                expect(queries.map(phoneLinkQueryKind)).toEqual([
                    "owners", "client-lock", "document-lock", "owners",
                ]);
                const clientLock = queries.find((query) => phoneLinkQueryKind(query) === "client-lock")!;
                expect(clientLock.sql).toContain("ORDER BY id");
                expect(clientLock.values).toEqual([mockClient.id, 55, 99, branchId]);
                const documentLock = queries.find((query) => phoneLinkQueryKind(query) === "document-lock")!;
                expect(documentLock.values).toEqual([10, 11, branchId]);
                // Nothing is written before both lock groups are held.
                expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
                // The other locked pointer clients (99, 55) are released from the documents
                // that move to the target first; only then does the target take the pointer.
                expect(prismaService.client.updateMany.mock.calls).toEqual([
                    [{
                        where: {
                            id: { in: [55, 99] },
                            branchId,
                            eDocId: { in: ["DOC-LATEST", "DOC-OLDER"] },
                        },
                        data: { eDocId: null },
                    }],
                    [{
                        where: { id: mockClient.id, branchId },
                        data: { eDocId: "DOC-LATEST" },
                    }],
                ]);
                expect(mockClient.eDocId).toBe("DOC-LATEST");
            });

            it.each([false, true])("preserves a newly owned document under the lock (lock-set retry=%s) and saves the client", async (retry) => {
                const mockClient = arrangeCandidates();
                const candidate = {
                    id: 11,
                    documentId: "DOC-LATEST",
                    clientId: null,
                    branchId,
                    customerPhone: "01012345678",
                    statusType: "060",
                    voidedAt: null,
                    detailPayload: matchingContractDetail(),
                    detailSourceUpdatedDate: new Date("2026-07-30T00:00:00Z"),
                    detailSyncedAt: new Date("2026-07-30T00:01:00Z"),
                };
                prismaService.eformsign_doc.findMany
                    .mockResolvedValueOnce([candidate])
                    .mockResolvedValue([{ ...candidate, clientId: 77 }]);
                prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 1 });
                // A new owner forces a retry if it was absent from the initial client lock set.
                arrangeQueries(retry ? [[99], [99, 77], [99, 77], [99, 77]] : [[99, 77]]);

                await expect(service.create(branchId, CREATE_DTO)).resolves.toBe(mockClient);

                const queries = phoneLinkQueries();
                expect(queries.filter((query) => phoneLinkQueryKind(query) === "document-lock")).toHaveLength(retry ? 2 : 1);
                const clientLocks = queries.filter((query) => phoneLinkQueryKind(query) === "client-lock");
                expect(clientLocks.map((query) => query.values)).toEqual(retry ? [
                    [mockClient.id, 99, branchId],
                    [mockClient.id, 77, 99, branchId],
                ] : [[mockClient.id, 77, 99, branchId]]);
                expect(prismaService.eformsign_doc.findMany).toHaveBeenNthCalledWith(
                    2,
                    expect.objectContaining({ select: expect.objectContaining({ clientId: true }) }),
                );
                expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
                expect(mockClient.eDocId).toBeNull();
            });

            it("releases another client's pointer even when the latest document already belongs to the target", async () => {
                const mockClient = arrangeCandidates();
                // DOC-LATEST is already the target's document, yet client 55 still points at it:
                // setting the target's pointer would raise P2002 on the unique e_doc_id.
                prismaService.eformsign_doc.findMany.mockResolvedValue([{
                    id: 11,
                    documentId: "DOC-LATEST",
                    clientId: mockClient.id,
                    branchId,
                    voidedAt: null,
                    stepRecipientSms: "고객 010-1234-5678",
                }]);
                arrangeQueries([[55]]);

                await service.create(branchId, CREATE_DTO);

                expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany.mock.calls).toEqual([
                    [{
                        where: { id: { in: [55] }, branchId, eDocId: { in: ["DOC-LATEST"] } },
                        data: { eDocId: null },
                    }],
                    [{
                        where: { id: mockClient.id, branchId },
                        data: { eDocId: "DOC-LATEST" },
                    }],
                ]);
                expect(mockClient.eDocId).toBe("DOC-LATEST");
            });

            it("writes no client other than the target when no other client is in the locked set", async () => {
                const mockClient = arrangeCandidates();
                arrangeQueries([[]]);

                await service.create(branchId, CREATE_DTO);

                expect(prismaService.client.updateMany.mock.calls).toEqual([
                    [{
                        where: { id: mockClient.id, branchId },
                        data: { eDocId: "DOC-LATEST" },
                    }],
                ]);
            });

            describe("D3: a voided contract newer than the pointer candidate", () => {
                const expectedBlockerQuery = (clientId: number, createdDate: Date, id: number) => ({
                    where: {
                        clientId,
                        voidedAt: { not: null },
                        AND: [
                            { OR: [{ documentKind: "contract" }, { documentKind: null }] },
                            { OR: [{ createdDate: { gt: createdDate } }, { createdDate, id: { gt: id } }] },
                        ],
                    },
                    select: { id: true },
                });

                it("claims the documents but does not write the pointer when a newer voided contract blocks", async () => {
                    const mockClient = arrangeCandidates();
                    arrangeQueries([[55]]);
                    prismaService.eformsign_doc.findFirst.mockResolvedValue({ id: 90 });
                    const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();
                    try {
                        await service.create(branchId, CREATE_DTO);

                        expect(prismaService.eformsign_doc.findFirst).toHaveBeenCalledTimes(1);
                        expect(prismaService.eformsign_doc.findFirst).toHaveBeenCalledWith(
                            expectedBlockerQuery(mockClient.id, new Date("2026-09-02T00:00:00Z"), 11),
                        );
                        // Ownership of both documents is still claimed and the other client's
                        // stale pointer to them released; only the pointer write is skipped.
                        expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                            where: expect.objectContaining({ id: { in: [11, 10] } }),
                        }));
                        expect(prismaService.client.updateMany.mock.calls).toEqual([
                            [{
                                where: { id: { in: [55] }, branchId, eDocId: { in: ["DOC-LATEST", "DOC-OLDER"] } },
                                data: { eDocId: null },
                            }],
                        ]);
                        expect(mockClient.eDocId).toBeNull();
                        expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
                        expect(errorLog).not.toHaveBeenCalledWith(expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"));
                    } finally {
                        errorLog.mockRestore();
                    }
                });

                it("keeps an existing pointer and releases nobody when the blocked latest document is not reassigned", async () => {
                    const mockClient = arrangeCandidates();
                    mockClient.eDocId = "DOC-EXISTING";
                    prismaService.eformsign_doc.findMany.mockResolvedValue([{
                        id: 11,
                        documentId: "DOC-LATEST",
                        clientId: mockClient.id,
                        branchId,
                        createdDate: new Date("2026-09-02T00:00:00Z"),
                        voidedAt: null,
                        stepRecipientSms: "고객 010-1234-5678",
                    }]);
                    arrangeQueries([[55]]);
                    prismaService.eformsign_doc.findFirst.mockResolvedValue({ id: 90 });
                    const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();
                    try {
                        await service.create(branchId, CREATE_DTO);

                        expect(prismaService.eformsign_doc.findFirst).toHaveBeenCalledTimes(1);
                        expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                        expect(mockClient.eDocId).toBe("DOC-EXISTING");
                        expect(errorLog).not.toHaveBeenCalledWith(expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"));
                    } finally {
                        errorLog.mockRestore();
                    }
                });

                it("takes the pointer when no voided contract is newer, querying only this client's voided contracts regardless of status", async () => {
                    const mockClient = arrangeCandidates();
                    arrangeQueries([[]]);
                    prismaService.eformsign_doc.findFirst.mockResolvedValue(null);

                    await service.create(branchId, CREATE_DTO);

                    const [query] = prismaService.eformsign_doc.findFirst.mock.calls[0]!;
                    expect(query).toEqual(expectedBlockerQuery(mockClient.id, new Date("2026-09-02T00:00:00Z"), 11));
                    // Another client's void never blocks (clientId scoped); a voided row mirrored
                    // as deleted (049) or purge-requested still blocks (no status/purge filter).
                    expect(query.where).not.toHaveProperty("statusType");
                    expect(query.where).not.toHaveProperty("permanentPurgeRequestedAt");
                    expect(prismaService.client.updateMany.mock.calls).toEqual([
                        [{ where: { id: mockClient.id, branchId }, data: { eDocId: "DOC-LATEST" } }],
                    ]);
                    expect(mockClient.eDocId).toBe("DOC-LATEST");
                });
            });

            it("gives up after three stale attempts, writes nothing and logs the phone-link failure", async () => {
                const mockClient = arrangeCandidates();
                // Every attempt finds one more owner after the document lock than it locked before.
                const answers = [[99], [99, 70], [99, 70], [99, 70, 71], [99, 70, 71], [99, 70, 71, 72]];
                arrangeQueries(answers);
                const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();

                try {
                    await expect(service.create(branchId, CREATE_DTO)).resolves.toBe(mockClient);

                    expect(phoneLinkQueries().filter((query) => phoneLinkQueryKind(query) === "document-lock")).toHaveLength(3);
                    expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
                    expect(mockClient.eDocId).toBeNull();
                    expect(errorLog).toHaveBeenCalledWith(
                        expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"),
                    );
                } finally {
                    errorLog.mockRestore();
                }
            });
        });

        it("links a matching partial contract to a client created after mirror ingestion", async () => {
            const branchId = "11111111-1111-1111-1111-111111111111";
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{
                    documentId: "DOC-PARTIAL",
                    branchId: null,
                }]);
            linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("linked");
            prismaService.client.findUnique.mockResolvedValue({
                eDocId: "DOC-PARTIAL",
            });

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith(
                "DOC-PARTIAL",
                {
                    linkExistingOnly: true,
                    existingClientId: mockClient.id,
                    existingClientBranchId: branchId,
                },
            );
            expect(prismaService.eformsign_doc.findMany).toHaveBeenNthCalledWith(2, {
                where: {
                    serviceRecordCaseId: null,
                    permanentPurgeRequestedAt: null,
                    statusType: { notIn: ["047", "049", "099"] },
                    syncStatus: { not: "ready" },
                    OR: [
                        { customerPhone: "01012345678" },
                        {
                            customerPhone: null,
                            stepRecipientSms: { contains: "5678" },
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
                                { documentKind: "contract" },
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
            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.findUnique).toHaveBeenCalledWith({
                where: { id: mockClient.id },
                select: { eDocId: true },
            });
            expect(mockClient.eDocId).toBe("DOC-PARTIAL");
            expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
            expect(documentSnapshotService.bumpCompanyEpoch).toHaveBeenCalledTimes(1);
        });

        it.each(["ambiguous", "needs_confirmation"])("does not refresh the client pointer or snapshots when a partial contract returns %s", async (result) => {
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{
                    documentId: "DOC-PARTIAL",
                    branchId: null,
                }]);
            linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue(result);

            await expect(service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            })).resolves.toBe(mockClient);

            expect(prismaService.client.findUnique).not.toHaveBeenCalled();
            expect(mockClient.eDocId).toBeNull();
            expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
            expect(documentSnapshotService.bumpCompanyEpoch).not.toHaveBeenCalled();
        });

        it("does not reassign a contract when its mirror generation is no longer ready", async () => {
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                {
                    id: 11,
                    documentId: "DOC-PURGED",
                    clientId: null,
                    branchId: null,
                    statusType: "060",
                    voidedAt: null,
                    detailPayload: matchingContractDetail(),
                    stepRecipientSms: "고객 010-1234-5678",
                },
            ]);
            prismaService.client.findMany.mockResolvedValue([{
                id: mockClient.id,
                branchId,
                phone: mockClient.phone,
            }]);
            prismaService.$queryRaw.mockResolvedValue([]);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(phoneLinkQueries().map(phoneLinkQueryKind)).toEqual([
                "owners", "client-lock", "document-lock", "owners",
            ]);
            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(mockClient.eDocId).toBeNull();
            expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
        });

        it("does not link a pre-lock phone candidate after its mirrored recipient changes", async () => {
            const mockClient = createClientEntity();
            const initialSourceUpdatedAt = new Date("2026-07-30T00:00:00.000Z");
            const initialSyncedAt = new Date("2026-07-30T00:01:00.000Z");
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany
                .mockResolvedValueOnce([{
                    id: 11,
                    documentId: "DOC-RECIPIENT-CHANGED",
                    clientId: null,
                    branchId: null,
                    statusType: "060",
                    voidedAt: null,
                    documentKind: null,
                    serviceRecordCaseId: null,
                    templateId: null,
                    customerPhone: "01012345678",
                    stepRecipientSms: "고객 010-1234-5678",
                    detailPayload: matchingContractDetail(),
                    detailSourceUpdatedDate: initialSourceUpdatedAt,
                    detailSyncedAt: initialSyncedAt,
                }])
                .mockResolvedValueOnce([{
                    id: 11,
                    documentKind: null,
                    serviceRecordCaseId: null,
                    templateId: null,
                    customerPhone: "01099998888",
                    stepRecipientSms: "고객 010-9999-8888",
                    detailPayload: null,
                    detailSourceUpdatedDate: new Date("2026-07-30T00:02:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T00:03:00.000Z"),
                }]);
            prismaService.client.findMany.mockResolvedValue([{
                id: mockClient.id,
                branchId,
                phone: mockClient.phone,
            }]);
            prismaService.$queryRaw.mockResolvedValue([{ id: 11 }]);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(prismaService.eformsign_doc.findMany).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({ where: { id: { in: [11] } } }),
            );
            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(mockClient.eDocId).toBeNull();
            expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
        });

        it("does not link a phone-stable candidate after its mirror generation changes", async () => {
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            prismaService.eformsign_doc.findMany
                .mockResolvedValueOnce([{
                    id: 11,
                    documentId: "DOC-GENERATION-CHANGED",
                    clientId: null,
                    branchId: null,
                    statusType: "060",
                    voidedAt: null,
                    documentKind: null,
                    serviceRecordCaseId: null,
                    templateId: null,
                    customerPhone: "01012345678",
                    stepRecipientSms: "고객 010-1234-5678",
                    detailPayload: matchingContractDetail(),
                    detailSourceUpdatedDate: new Date("2026-07-30T00:00:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T00:01:00.000Z"),
                }])
                .mockResolvedValueOnce([{
                    id: 11,
                    documentKind: null,
                    serviceRecordCaseId: null,
                    templateId: null,
                    customerPhone: "01012345678",
                    stepRecipientSms: "고객 010-1234-5678",
                    detailPayload: null,
                    detailSourceUpdatedDate: new Date("2026-07-30T00:02:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T00:03:00.000Z"),
                }]);
            prismaService.client.findMany.mockResolvedValue([{
                id: mockClient.id,
                branchId,
                phone: mockClient.phone,
            }]);
            prismaService.$queryRaw.mockResolvedValue([{ id: 11 }]);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(mockClient.eDocId).toBeNull();
            expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
        });

        it("does not claim a legacy service-record document whose kind has not been backfilled", async () => {
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            configService.get.mockImplementation((key: string) =>
                key === "EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID"
                    ? "service-record-template"
                    : undefined,
            );
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                {
                    id: 11,
                    documentId: "SERVICE-RECORD-LEGACY",
                    clientId: null,
                    branchId: null,
                    statusType: "060",
                    voidedAt: null,
                    documentKind: null,
                    serviceRecordCaseId: null,
                    templateId: "service-record-template",
                    stepRecipientSms: "고객 010-1234-5678",
                    customerPhone: "01012345678",
                    detailPayload: matchingContractDetail(),
                },
            ]);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });

            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        it("calls ensureDefaultRulesForBranch then syncClientRulesForClient with suppressGreeting=true when suppressGreetingSms is set", async () => {
            // Arrange
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);

            const params = {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                suppressGreetingSms: true,
            };

            // Act
            await service.create(branchId, params);

            // Assert
            expect(triggerService.ensureDefaultRulesForBranch).toHaveBeenCalledWith(branchId);
            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
                branchId,
                mockClient.id,
                true,
                true,
            );
        });

        it("does not apply automatic message routines when applyMessageAutomation is false", async () => {
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                applyMessageAutomation: false,
            });

            expect(triggerService.ensureDefaultRulesForBranch).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistClientIntent).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistScheduleIntent).not.toHaveBeenCalled();
        });

        it("does not schedule assignment or service-record messages when message automation is false", async () => {
            const mockClient = createClientEntity();
            createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                client: mockClient,
                scheduleId: 42,
            });

            await service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                primaryEmployeeId: 7,
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                applyMessageAutomation: false,
            });

            expect(triggerService.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistClientIntent).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistScheduleIntent).not.toHaveBeenCalled();
        });

        it("rejects a duplicate phone unless reuseExistingClient is explicitly enabled", async () => {
            clientRepository.findByPhone.mockResolvedValue(createClientEntity());

            await expect(service.create(branchId, {
                name: "Duplicate Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            })).rejects.toMatchObject({
                status: 409,
                response: clientProblemResponse("CLIENT_PHONE_ALREADY_REGISTERED", "/phone", "INVALID_VALUE", "같은 전화번호의 고객이 이미 등록되어 있습니다."),
            });
        });

        it("rejects contract auto registration when the branch setting is disabled", async () => {
            systemSettingService.getClientAutoRegistrationEnabled.mockResolvedValue(false);

            await expect(service.create(branchId, {
                name: "Auto Client",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                source: "contract_auto_registration",
            })).rejects.toThrow("자동 고객 등록이 꺼져 있습니다. 고객을 먼저 등록한 뒤 계약서를 생성해 주세요.");
        });

        it.each([
            [false, true],
            [true, false],
        ])("persists suppressGreetingSms=%s when auto-registration greeting enabled=%s", async (greetingEnabled, expectedSuppressed) => {
            const client = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(client);
            systemSettingService.getGreetingOnAutoRegistrationEnabled.mockResolvedValue(greetingEnabled);

            await service.create(branchId, {
                name: "Auto Client",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                source: "contract_auto_registration",
                suppressGreetingSms: greetingEnabled,
            });

            expect(createClientUsecase.execute).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ suppressGreetingSms: expectedSuppressed }),
                expect.anything(),
                KR_BUILTIN_CALENDAR,
            );
            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
                branchId,
                client.id,
                true,
                expectedSuppressed,
            );
        });

        it("rejects a service period whose end date precedes its start date", async () => {
            await expect(service.create(branchId, {
                name: "Invalid Period",
                startDate: "2026-07-18",
                endDate: "2026-07-17",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            })).rejects.toMatchObject({
            status: 400,
            response: clientProblemResponse("CLIENT_SERVICE_PERIOD_INVALID", "/endDate", "INVALID_VALUE", "서비스 시작일은 종료일보다 늦을 수 없습니다."),
        });
        });

        it("does not resolve client creation before automatic message jobs are synchronized", async () => {
            const mockClient = createClientEntity();
            const syncCompletion = createDeferred();
            const syncStarted = createDeferred();
            createClientUsecase.execute.mockResolvedValue(mockClient);
            triggerService.syncClientRulesForClient.mockImplementation(() => {
                syncStarted.resolve();
                return syncCompletion.promise;
            });

            let resolved = false;
            const creation = service.create(branchId, {
                name: "New Client",
                phone: "010-1234-5678",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            });
            void creation.then(() => {
                resolved = true;
            });

            await syncStarted.promise;
            await Promise.resolve();
            expect(resolved).toBe(false);

            syncCompletion.resolve();
            await expect(creation).resolves.toBe(mockClient);
        });

        describe("given client data with both primary and secondary employees", () => {
            it("should create single schedule with both employees", async () => {
                // Arrange
                const mockClient = createClientEntity();
                const mockSchedule = { id: 10, clientId: 1 };
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: mockClient,
                    scheduleId: mockSchedule.id,
                });

                const params = {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 6,
                    address: "123 Main St",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                };

                // Act
                await service.create(branchId, params);

                // Assert
                expect(createClientUsecase.executeWithInitialSchedule).toHaveBeenCalledWith(
                    branchId,
                    expect.any(Object),
                    expect.objectContaining({
                        primaryEmployeeId: 5,
                        secondaryEmployeeId: 6,
                    }),
                    expect.anything(),
                    KR_BUILTIN_CALENDAR,
                    [],
                );
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(10);
            });
        });

        describe("phone deduplication (reuse-existing)", () => {
            it("rejects unconfirmed duplicate-phone creation with the public conflict code and no clientId payload", async () => {
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);

                const error: unknown = await service.create(branchId, {
                    name: "New Client",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                }).catch((caught: unknown) => caught);
                expect(error).toMatchObject({
                    status: 409,
                    response: clientProblemResponse("CLIENT_PHONE_ALREADY_REGISTERED", "/phone", "INVALID_VALUE", "같은 전화번호의 고객이 이미 등록되어 있습니다."),
                });
                // 소비자는 코드로 중복을 식별한다: 레거시 clientId 페이로드는 일부러 제거된다.
                expect((error as { response: Record<string, unknown> }).response["clientId"]).toBeUndefined();
            });

            it("reuses the existing client when a client with the same normalized phone already exists in the branch", async () => {
                // Arrange
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);

                const params = {
                    name: "New Client",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                };

                // Act
                const result = await service.create(branchId, params);

                // Assert: returns the existing client unchanged
                expect(result).toBe(existingClient);
                // Assert: no new client was created
                expect(createClientUsecase.execute).not.toHaveBeenCalled();
                expect(clientRepository.create).not.toHaveBeenCalled();
                // Assert: no side-effects fired
                expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            });

            it("initializes the service-record lifecycle when reusing a client without an assignment", async () => {
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);

                await service.create(branchId, {
                    name: "Existing Client",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                });

                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                    existingClient.id,
                    prismaService,
                    KR_BUILTIN_CALENDAR,
                );
            });

            it("links matching contracts when reusing an existing client by phone", async () => {
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);
                prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 1 });
                prismaService.client.findUnique.mockResolvedValue(lockedClientRow(existingClient));
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    {
                        id: 9,
                        documentId: "DOC-0009",
                        clientId: null,
                        statusType: "060",
                        voidedAt: null,
                        detailPayload: matchingContractDetail(),
                        stepRecipientSms: "고객 010-1234-5678",
                    },
                ]);

                await service.create(branchId, {
                    name: "Existing",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                });

                expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledWith({
                    where: {
                        id: { in: [9] },
                        permanentPurgeRequestedAt: null,
                        AND: ELIGIBLE_LINK_STATE,
                        syncStatus: "ready",
                        detailSourceUpdatedDate: { not: null },
                        detailSyncedAt: { not: null },
                        OR: [
                            { branchId },
                            { branchId: null, clientId: null },
                        ],
                    },
                    data: {
                        branchId,
                        clientId: existingClient.id,
                        documentKind: "contract",
                    },
                });
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: {
                        id: existingClient.id,
                        branchId,
                    },
                    data: { eDocId: "DOC-0009" },
                });
                expect(existingClient.eDocId).toBe("DOC-0009");
            });

            it("creates the missing assignment when a duplicate client is reused with a selected employee", async () => {
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                prismaService.employee_schedule.create.mockResolvedValue({ id: 33, clientId: existingClient.id });

                const result = await service.create(branchId, {
                    name: "New Client",
                    phone: "010-1234-5678",
                    primaryEmployeeId: 5,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                });

                expect(result).toBe(existingClient);
                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: existingClient.id,
                        branchId,
                        primaryEmployeeId: 5,
                        replaced: false,
                    }),
                });
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(33);
            });

            it("keeps general automation off and schedules the link for a fresh assignment to a reused client", async () => {
                const existingClient = createClientEntity();
                clientRepository.findByPhone.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                prismaService.employee_schedule.create.mockResolvedValue({
                    id: 33,
                    clientId: existingClient.id,
                });

                await service.create(branchId, {
                    name: "Existing Client",
                    phone: "010-1234-5678",
                    primaryEmployeeId: 5,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    reuseExistingClient: true,
                    applyMessageAutomation: false,
                });

                expect(prismaService.employee_schedule.create).toHaveBeenCalled();
                expect(triggerService.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(33);
            });

            it("rejects an employee that does not belong to the client branch", async () => {
                prismaService.employee.findMany.mockResolvedValue([]);

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 999,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toMatchObject({ response: { code: "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE" } });

                expect(createClientUsecase.execute).not.toHaveBeenCalled();
                expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            });

            it("activates selected unavailable employees and creates the client in one transaction after confirmation", async () => {
                const mockClient = createClientEntity();
                createClientUsecase.executeWithInitialSchedule.mockResolvedValue({
                    client: mockClient,
                    scheduleId: 10,
                });
                prismaService.employee.findMany
                    .mockResolvedValueOnce([
                        { id: 5, name: "Employee 5", branchId, deletedAt: null, openToNextWork: false },
                        { id: 6, name: "Employee 6", branchId, deletedAt: null, openToNextWork: false },
                    ])
                    .mockResolvedValueOnce([
                        { id: 5, name: "Employee 5", branchId, deletedAt: null, openToNextWork: true },
                        { id: 6, name: "Employee 6", branchId, deletedAt: null, openToNextWork: true },
                    ]);

                await service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 6,
                    confirmedUnavailableEmployeeIds: [5, 6],
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                });

                expect(prismaService.employee.updateMany).toHaveBeenCalledWith({
                    where: {
                        id: { in: [5, 6] },
                        branchId,
                        deletedAt: null,
                        openToNextWork: false,
                    },
                    data: { openToNextWork: true },
                });
                expect(prismaService.employee.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
                    createClientUsecase.executeWithInitialSchedule.mock.invocationCallOrder[0]!,
                );
                expect(createClientUsecase.executeWithInitialSchedule).toHaveBeenCalled();
            });

            it("returns the server-current unavailable employee identities before any mutation", async () => {
                prismaService.employee.findMany.mockResolvedValueOnce([
                    { id: 5, name: "김관리", branchId, deletedAt: null, openToNextWork: false },
                ]);

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toMatchObject({
                    response: {
                        code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED",
                        unavailableEmployees: [{ id: 5, name: "김관리" }],
                    },
                });

                expect(prismaService.employee.updateMany).not.toHaveBeenCalled();
                expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            });

            it("rejects and re-prompts when the locked unavailable set differs from the confirmed set", async () => {
                prismaService.employee.findMany.mockResolvedValueOnce([
                    { id: 5, name: "김주", branchId, deletedAt: null, openToNextWork: false },
                    { id: 6, name: "이보조", branchId, deletedAt: null, openToNextWork: false },
                ]);

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 6,
                    confirmedUnavailableEmployeeIds: [5],
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toMatchObject({
                    response: {
                        code: "EMPLOYEE_ACTIVATION_CONFIRMATION_REQUIRED",
                        unavailableEmployees: [
                            { id: 5, name: "김주" },
                            { id: 6, name: "이보조" },
                        ],
                    },
                });

                expect(prismaService.employee.updateMany).not.toHaveBeenCalled();
                expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            });

            it("does not activate or assign an employee outside the client branch after confirmation", async () => {
                prismaService.employee.findMany.mockResolvedValue([]);

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 999,
                    confirmedUnavailableEmployeeIds: [999],
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toThrow("선택한 제공인력이 해당 지점 소속이 아니거나 배정 가능한 상태가 아니에요.");

                expect(prismaService.employee.updateMany).not.toHaveBeenCalled();
                expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            });

            it("does not activate or assign a soft-deleted employee after confirmation", async () => {
                prismaService.employee.findMany.mockResolvedValue([
                    { id: 5, name: "Deleted", branchId, deletedAt: new Date(), openToNextWork: false },
                ]);

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    confirmedUnavailableEmployeeIds: [5],
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toThrow("선택한 제공인력이 해당 지점 소속이 아니거나 배정 가능한 상태가 아니에요.");

                expect(prismaService.employee.updateMany).not.toHaveBeenCalled();
                expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            });

            it("keeps activation inside the client-create transaction when creation fails", async () => {
                let employeeIsAvailable = false;
                prismaService.employee.findMany.mockImplementation(({ where }) => Promise.resolve(
                    where.id.in.map((id: number) => ({
                        id,
                        name: `Employee ${id}`,
                        branchId,
                        deletedAt: null,
                        openToNextWork: employeeIsAvailable,
                    })),
                ));
                prismaService.employee.updateMany.mockImplementation(async () => {
                    employeeIsAvailable = true;
                    return { count: 1 };
                });
                prismaService.$transaction.mockImplementationOnce(async (callback) => {
                    const originalAvailability = employeeIsAvailable;
                    try {
                        return await callback(prismaService);
                    } catch (error) {
                        employeeIsAvailable = originalAvailability;
                        throw error;
                    }
                });
                createClientUsecase.executeWithInitialSchedule.mockRejectedValueOnce(new Error("create failed"));

                await expect(service.create(branchId, {
                    name: "New Client",
                    primaryEmployeeId: 5,
                    confirmedUnavailableEmployeeIds: [5],
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toThrow("create failed");

                expect(prismaService.employee.updateMany).toHaveBeenCalled();
                expect(employeeIsAvailable).toBe(false);
            });

            it("creates a new client when no client with that phone exists in the branch", async () => {
                // Arrange — findByPhone returns null (no duplicate)
                clientRepository.findByPhone.mockResolvedValue(null);
                const mockClient = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(mockClient);

                const params = {
                    name: "New Client",
                    phone: "010-9999-0000",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                };

                // Act
                const result = await service.create(branchId, params);

                // Assert: normal create path ran
                expect(createClientUsecase.execute).toHaveBeenCalledTimes(1);
                expect(result).toBe(mockClient);
            });
        });

        describe("contract auto registration", () => {
            it("rejects creation when auto registration is disabled", async () => {
                systemSettingService.getClientAutoRegistrationEnabled.mockResolvedValue(false);

                await expect(service.create(branchId, {
                    name: "Auto Client",
                    source: "contract_auto_registration",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                })).rejects.toMatchObject({
                    status: 409,
                    response: expect.objectContaining({
                        message: "자동 고객 등록이 꺼져 있습니다. 고객을 먼저 등록한 뒤 계약서를 생성해 주세요.",
                    }),
                });
                expect(createClientUsecase.execute).not.toHaveBeenCalled();
            });

            it.each([
                [false, true],
                [true, false],
            ])("persists suppressGreetingSms=%s when greeting enabled is %s", async (greetingEnabled, expectedSuppress) => {
                const createdClient = createClientEntity();
                createClientUsecase.execute.mockResolvedValue(createdClient);
                systemSettingService.getGreetingOnAutoRegistrationEnabled.mockResolvedValue(greetingEnabled);

                await service.create(branchId, {
                    name: "Auto Client",
                    source: "contract_auto_registration",
                    suppressGreetingSms: greetingEnabled,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                });

                expect(createClientUsecase.execute).toHaveBeenCalledWith(
                    branchId,
                    expect.objectContaining({ suppressGreetingSms: expectedSuppress }),
                    expect.anything(),
                    KR_BUILTIN_CALENDAR,
                );
                expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
                    branchId,
                    createdClient.id,
                    true,
                    expectedSuppress,
                );
            });
        });

        it("rejects a service period whose end date is before its start date", async () => {
            await expect(service.create(branchId, {
                name: "Invalid Period",
                startDate: "2026-08-02",
                endDate: "2026-08-01",
                careCenter: false,
                voucherClient: true,
                breastPump: false,
            })).rejects.toMatchObject({
            status: 400,
            response: clientProblemResponse("CLIENT_SERVICE_PERIOD_INVALID", "/endDate", "INVALID_VALUE", "서비스 시작일은 종료일보다 늦을 수 없습니다."),
        });
        });
    });

    // ============================================
    // update
    // ============================================
    describe("smsAutomationEnabled in responses", () => {
        it("reports a stored false in the list and detail outputs", async () => {
            const optedOut = createClientEntity();
            optedOut.smsAutomationEnabled = false;
            prismaService.eformsign_doc.findMany.mockResolvedValue([]);
            listClientsUsecase.execute.mockResolvedValue([optedOut]);
            findClientByIdUsecase.execute.mockResolvedValue(optedOut);

            const [listed] = await service.findAll(branchId);
            const detail = await service.findById(branchId, optedOut.id);

            expect(listed?.smsAutomationEnabled).toBe(false);
            expect(detail?.smsAutomationEnabled).toBe(false);
        });
    });

    describe("update", () => {
        it("rejects malformed phone before reading or mutating the client", async () => {
            await expect(service.update(branchId, 1, { phone: "not-a-phone" }))
                .rejects.toMatchObject({
                    status: 400,
                    response: clientProblemResponse("VALIDATION_FAILED", "/phone", "INVALID_FORMAT", "연락처가 올바른 국내 전화번호 형식이 아닙니다."),
                });

            expect(findClientByIdUsecase.execute).not.toHaveBeenCalled();
            expect(clientRepository.findByPhone).not.toHaveBeenCalled();
            expect(prismaService.$transaction).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });

        describe("per-client service days", () => {
            // 2026-12-14 is a Monday: 10 sessions end 12-28 on weekdays, 12-24 with Saturday service.
            const shorten = { endDate: "2026-12-24", duration: 10 };
            const ofClient = (allowSaturdayService: boolean) => {
                const client = createClientEntity();
                client.startDate = new Date("2026-12-14T00:00:00Z");
                client.endDate = new Date("2026-12-28T00:00:00Z");
                client.duration = 10;
                client.allowSaturdayService = allowSaturdayService;
                return client;
            };

            it("accepts the Saturday-inclusive period for a Saturday-enabled client", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(true));

                await service.update(branchId, 1, shorten);

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ endDate: new Date("2026-12-24"), duration: 10 }),
                }));
            });

            it("rejects the same period for a client without Saturday service", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(false));

                await expect(service.update(branchId, 1, shorten)).rejects.toMatchObject({ status: 400 });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("judges the period on the flags of this same patch and persists them", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(false));

                await service.update(branchId, 1, { ...shorten, allowSaturdayService: true });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ allowSaturdayService: true, endDate: new Date("2026-12-24") }),
                }));
                const data = prismaService.client.updateMany.mock.calls[0]![0].data;
                expect(data.allowSundayService).toBeUndefined();
                expect(data.allowHolidayService).toBeUndefined();
            });

            it("a patch that turns Saturday off rejects a period only Saturday service could hold", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(true));

                await expect(service.update(branchId, 1, { ...shorten, allowSaturdayService: false }))
                    .rejects.toMatchObject({ status: 400 });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("re-checks the period against the locked row's flags, not the stale preflight copy", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(true));
                prismaService.client.findUnique.mockResolvedValue({
                    ...ofClient(false),
                    branchId,
                });

                await expect(service.update(branchId, 1, shorten)).rejects.toMatchObject({ status: 400 });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("rejects a null flag before reading the client write", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(ofClient(true));

                await expect(service.update(branchId, 1, { allowSundayService: null } as never))
                    .rejects.toMatchObject({ status: 400 });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });
        });

        describe("saving service-day flags without realignment", () => {
            const storedClient = (flags: { sat?: boolean; sun?: boolean; hol?: boolean } = {}) => {
                const client = createClientEntity();
                client.startDate = new Date("2026-12-14T00:00:00Z");
                client.endDate = new Date("2026-12-28T00:00:00Z");
                client.duration = 10;
                client.allowSaturdayService = flags.sat ?? false;
                client.allowSundayService = flags.sun ?? false;
                client.allowHolidayService = flags.hol ?? false;
                return client;
            };
            const callOrder = (mock: jest.Mock) => mock.mock.invocationCallOrder[0]!;

            it("writes planned-mode flags without rewriting sessions and syncs once on the same transaction", async () => {
                const client = storedClient();
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.client.findUnique.mockResolvedValue({ ...client, branchId });
                const caseUpdate = jest.fn();
                const dayUpdate = jest.fn();
                Object.assign(prismaService.service_record_case, {
                    findUnique: jest.fn().mockResolvedValue({
                        id: "case-1", branchId, status: "IN_PROGRESS", requiredSessionCount: 10,
                        plannedSessions: ["14", "15", "16", "17", "18", "21", "22", "23", "24", "28"].map((day, index) => ({
                            sessionIndex: index + 1,
                            serviceDate: `2026-12-${day}`,
                            originalDate: `2026-12-${day}`,
                            assignmentId: "a-1", scheduleId: 5, employeeId: 7, provenanceVersion: "1",
                        })),
                    }),
                    update: caseUpdate,
                });
                Object.assign(prismaService, { service_record_day: { updateMany: dayUpdate } });
                prismaService.$queryRaw.mockResolvedValue([{ id: "case-1" }]);

                await createServiceWith().update(branchId, 1, { allowSaturdayService: true });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ allowSaturdayService: true }),
                });
                expectNoDateWrites();
                expect(caseUpdate).not.toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ plannedSessions: expect.anything() }),
                }));
                expect(dayUpdate).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledTimes(1);
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                    1, prismaService, expect.anything(), undefined, expect.any(Function), { deferSessionCut: true },
                );
                expect(callOrder(prismaService.client.updateMany))
                    .toBeLessThan(callOrder(serviceRecordLifecycleService.ensureAllForClient));
            });

            it.each([
                ["Sunday", { allowSundayService: true }],
                ["holiday", { allowHolidayService: true }],
            ])("writes the %s flag without realignment", async (_label, patch) => {
                findClientByIdUsecase.execute.mockResolvedValue(storedClient());

                await createServiceWith().update(branchId, 1, patch);

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining(patch),
                });
                expectNoDateWrites();
            });

            it("does not re-lay when no flag is in the update or the flags equal the stored ones", async () => {
                const withCollaborators = createServiceWith();
                findClientByIdUsecase.execute.mockResolvedValue(storedClient({ sat: true }));

                await withCollaborators.update(branchId, 1, { name: "Renamed" });
                await withCollaborators.update(branchId, 1, { allowSaturdayService: true });
                await withCollaborators.update(branchId, 1, { allowSundayService: false, allowHolidayService: false });

                expectNoDateWrites();
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledTimes(3);
            });

            it("does not re-lay regardless of a stale preflight flag value", async () => {
                const withCollaborators = createServiceWith();
                // The pre-read says Saturday is off, the locked row already has it on: no change.
                findClientByIdUsecase.execute.mockResolvedValue(storedClient({ sat: false }));
                prismaService.client.findUnique.mockResolvedValue({ ...storedClient({ sat: true }), branchId });
                await withCollaborators.update(branchId, 1, { allowSaturdayService: true });
                expectNoDateWrites();

                // The pre-read says on, the locked row says off: changed.
                findClientByIdUsecase.execute.mockResolvedValue(storedClient({ sat: true }));
                prismaService.client.findUnique.mockResolvedValue({ ...storedClient({ sat: false }), branchId });
                await withCollaborators.update(branchId, 1, { allowSaturdayService: true });
                expectNoDateWrites();
            });

            it("stores the supplied end date exactly when flags also change", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(storedClient());

                await createServiceWith().update(branchId, 1, {
                    allowSaturdayService: true,
                    endDate: "2026-12-30",
                    duration: 10,
                });

                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({
                        allowSaturdayService: true,
                        endDate: new Date("2026-12-30T00:00:00Z"),
                    }),
                });
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledTimes(1);
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
            });

            it("creates an assignment schedule with changed flags", async () => {
                const withCollaborators = createServiceWith();
                findClientByIdUsecase.execute.mockResolvedValue(storedClient());
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 5, primaryEmployeeId: 7, secondaryEmployeeId: null, startDate: new Date("2026-12-14"), endDate: new Date("2026-12-28"),
                });
                prismaService.employee_schedule.create.mockResolvedValue({ id: 6 });

                await withCollaborators.update(branchId, 1, { allowSaturdayService: true, primaryEmployeeId: 9 });

                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({ clientId: 1, branchId, primaryEmployeeId: 9 }),
                });
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ allowSaturdayService: true }),
                });
            });
        });

        describe("smsAutomationEnabled", () => {
            it.each([false, true])("writes only the flag when %s is the sole requested change", async (enabled) => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                await service.update(branchId, 1, { smsAutomationEnabled: enabled });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ smsAutomationEnabled: enabled }),
                });
            });

            it("leaves the column out of the write when the flag is not supplied", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                await service.update(branchId, 1, { address: "Somewhere" });

                const data = prismaService.client.updateMany.mock.calls[0]![0].data;
                expect(data.smsAutomationEnabled).toBeUndefined();
            });
        });

        describe("given existing client and no employee change", () => {
            it.each([
                { scenario: "an unchanged re-sent duration", stored: 10, supplied: 10, validated: undefined, written: 10 },
                { scenario: "an explicitly changed duration", stored: 10, supplied: 12, validated: 12, written: 12 },
                { scenario: "an explicitly supplied first duration", stored: null, supplied: 12, validated: 12, written: 12 },
                { scenario: "an omitted duration derived for the client row", stored: null, supplied: undefined, validated: undefined, written: 15 },
            ])("validates and writes the correct durations for $scenario", async ({ stored, supplied, validated, written }) => {
                const client = createClientEntity();
                client.startDate = new Date("2026-12-07");
                client.duration = stored;
                findClientByIdUsecase.execute.mockResolvedValue(client);

                await service.update(branchId, client.id, { endDate: "2026-12-28", duration: supplied });

                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({
                    clientId: client.id, endDate: new Date("2026-12-28"), duration: validated,
                }), prismaService);
                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ duration: written }),
                }));
            });

            it("returns both service-record flags in the updated client", async () => {
                const client = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.service_record_case.findMany.mockResolvedValue([
                    { clientId: client.id, status: "DOCUMENTS_CREATED" },
                ]);

                await expect(service.update(branchId, client.id, { address: "Somewhere" })).resolves.toMatchObject({
                    id: client.id, serviceRecordFinalized: true, serviceRecordCompleted: true,
                });
            });

            it("runs the internal claim before client writes on the same transaction", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                const beforeWrite = jest.fn(async () => undefined);

                await service.update(branchId, existingClient.id, { endDate: "2024-05-30" }, beforeWrite);

                expect(beforeWrite).toHaveBeenCalledWith(prismaService);
                expect(beforeWrite.mock.invocationCallOrder[0])
                    .toBeLessThan(prismaService.client.updateMany.mock.invocationCallOrder[0] ?? 0);
                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
            });

            it("moves the finalized cases after a date edit, and leaves them alone otherwise", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, existingClient.id, { address: "Somewhere" });
                expect(serviceRecordLifecycleService.syncFinalizedPeriods).not.toHaveBeenCalled();

                await service.update(branchId, existingClient.id, { endDate: "2024-05-30" });

                expect(serviceRecordLifecycleService.syncFinalizedPeriods).toHaveBeenCalledTimes(1);
                expect(serviceRecordLifecycleService.syncFinalizedPeriods).toHaveBeenCalledWith(
                    existingClient.id, prismaService, branchId,
                );
                // Lifecycle sync skips finalized cases, so the finalized pass comes after it.
                const syncOrder = serviceRecordLifecycleService.ensureAllForClient.mock.invocationCallOrder;
                expect(syncOrder[syncOrder.length - 1]!)
                    .toBeLessThan(serviceRecordLifecycleService.syncFinalizedPeriods.mock.invocationCallOrder[0]!);
            });

            it("does not write client state when the internal claim rejects", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
                const beforeWrite = jest.fn(async () => { throw new ConflictException({ code: "ITEM_NOT_OPEN" }); });

                await expect(service.update(branchId, 1, { endDate: "2024-05-30" }, beforeWrite))
                    .rejects.toMatchObject({ response: { code: "ITEM_NOT_OPEN" } });

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
            });

            it("revalidates a service-period change inside the owning transaction", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                serviceRecordLifecycleService.validatePeriodChange.mockImplementation(
                    async (_params: unknown, transaction?: unknown) => {
                        if (transaction) {
                            throw new ConflictException({ code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" });
                        }
                    },
                );

                await expect(service.update(branchId, existingClient.id, {
                    endDate: "2026-05-01",
                })).rejects.toMatchObject({
                    response: { code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" },
                });

                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith(
                    expect.objectContaining({ clientId: existingClient.id }),
                    expect.anything(),
                );
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            });

            describe("expectedEndDate guard", () => {
                it("rejects with SERVICE_RECORD_WRITE_TARGET_CHANGED when the end date moved since the snapshot", async () => {
                    const existingClient = createClientEntity(); // endDate 2024-06-01
                    findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                    await expect(service.update(branchId, existingClient.id, {
                        endDate: "2024-05-30",
                        expectedEndDate: "2024-05-31",
                    })).rejects.toMatchObject({
                        status: 409,
                        response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
                    });

                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
                });

                it("rejects when the client has no end date but one was expected", async () => {
                    const existingClient = createClientEntity();
                    existingClient.endDate = null;
                    findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                    await expect(service.update(branchId, existingClient.id, {
                        endDate: "2024-05-30",
                        expectedEndDate: "2024-06-01",
                    })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });

                it("writes normally when the end date still matches, without persisting the guard", async () => {
                    const existingClient = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                    await service.update(branchId, existingClient.id, {
                        endDate: "2024-05-30",
                        expectedEndDate: "2024-06-01",
                    });

                    const { data } = prismaService.client.updateMany.mock.calls[0][0];
                    expect(data.endDate).toEqual(new Date("2024-05-30"));
                    expect(data).not.toHaveProperty("expectedEndDate");
                });

                it("treats a guard on its own as no update", async () => {
                    const existingClient = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                    await expect(service.update(branchId, existingClient.id, { expectedEndDate: "2000-01-01" }))
                        .resolves.toBe(existingClient);
                    expect(prismaService.$transaction).not.toHaveBeenCalled();
                });

                it("checks the end date of the row read after locking, not the stale preflight copy", async () => {
                    const staleClient = createClientEntity(); // endDate 2024-06-01
                    findClientByIdUsecase.execute.mockResolvedValue(staleClient);
                    prismaService.client.findUnique.mockResolvedValue({
                        ...staleClient,
                        branchId,
                        endDate: new Date("2024-06-05T00:00:00.000Z"),
                    });

                    await expect(service.update(branchId, staleClient.id, {
                        endDate: "2024-05-30",
                        expectedEndDate: "2024-06-01",
                    })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });
            });

            describe("expectedServiceDays guard", () => {
                const SATURDAY_ONLY = {
                    allowSaturdayService: true,
                    allowSundayService: false,
                    allowHolidayService: false,
                };

                it("rejects with SERVICE_RECORD_WRITE_TARGET_CHANGED when the locked row's flags differ from the snapshot", async () => {
                    const staleClient = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(staleClient);
                    prismaService.client.findUnique.mockResolvedValue({
                        ...staleClient,
                        branchId,
                        allowSaturdayService: false,
                    });

                    await expect(service.update(branchId, staleClient.id, {
                        endDate: "2024-05-30",
                        expectedServiceDays: SATURDAY_ONLY,
                    })).rejects.toMatchObject({
                        status: 409,
                        response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
                    });
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });

                it("writes normally when the locked flags still match, without persisting the guard", async () => {
                    const staleClient = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(staleClient);
                    prismaService.client.findUnique.mockResolvedValue({
                        ...staleClient,
                        branchId,
                        allowSaturdayService: true,
                    });

                    await service.update(branchId, staleClient.id, {
                        endDate: "2024-05-30",
                        expectedServiceDays: SATURDAY_ONLY,
                    });

                    const { data } = prismaService.client.updateMany.mock.calls[0][0];
                    expect(data.endDate).toEqual(new Date("2024-05-30"));
                    expect(data).not.toHaveProperty("expectedServiceDays");
                });

                it("treats a guard on its own as no update", async () => {
                    const existingClient = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                    await expect(service.update(branchId, existingClient.id, { expectedServiceDays: SATURDAY_ONLY }))
                        .resolves.toBe(existingClient);
                    expect(prismaService.$transaction).not.toHaveBeenCalled();
                });
            });

            it("should update client without creating new schedule", async () => {
                // Arrange
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();

                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                updateClientUsecase.execute.mockResolvedValue(updatedClient);

                // Act
                const result = await service.update(branchId, 1, { name: "New Name", address: "New Address" });

                // Assert
                expect(findClientByIdUsecase.execute).toHaveBeenCalledWith(branchId, 1);
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ name: "New Name", address: "New Address" }),
                }));
                expect(result).toBe(existingClient);
            });

            it("loads the branch calendar before the transaction and hands it to the lifecycle repair", async () => {
                const calendar = createKrBusinessDayCalendar(
                    [...(KOREAN_HOLIDAY_CALENDAR[2024] ?? []), "2024-03-05"],
                    { supportedYears: [2024], version: "branch-test" },
                );
                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, existingClient.id, { name: "새 고객 이름" });

                expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
                expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                    .toBeLessThan((prismaService.$transaction as jest.Mock).mock.invocationCallOrder[0]!);
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                    existingClient.id, expect.anything(), calendar, undefined, expect.any(Function), { deferSessionCut: true },
                );
            });

            it("should refresh assignment jobs when the client name changes", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, existingClient.id, { name: "새 고객 이름" });

                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith(
                    branchId,
                    existingClient.id,
                );
            });

            it("persists one deduped retry intent per active schedule when refresh is retryable", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                triggerService.syncEmployeeAssignmentRulesForClient.mockResolvedValue(false);
                prismaService.employee_schedule.findMany.mockResolvedValue([
                    { id: 12 },
                    { id: 9 },
                    { id: 12 },
                ]);

                await service.update(branchId, existingClient.id, { name: "새 고객 이름" });

                expect(prismaService.employee_schedule.findMany).toHaveBeenCalledWith({
                    where: { branchId, clientId: existingClient.id, replaced: false },
                    select: { id: true },
                    orderBy: { id: "asc" },
                });
                expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenCalledTimes(2);
                expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenNthCalledWith(
                    1,
                    prismaService,
                    expect.objectContaining({
                        branchId,
                        clientId: existingClient.id,
                        scheduleId: 9,
                        includePast: true,
                        intentAt: expect.any(Date),
                        replaceExisting: true,
                    }),
                );
                expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenNthCalledWith(
                    2,
                    prismaService,
                    expect.objectContaining({
                        branchId,
                        clientId: existingClient.id,
                        scheduleId: 12,
                        includePast: true,
                        intentAt: expect.any(Date),
                        replaceExisting: true,
                    }),
                );
            });

            it("persists schedule retry intents when the immediate refresh throws", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                triggerService.syncEmployeeAssignmentRulesForClient.mockRejectedValue(
                    new Error("assignment refresh unavailable"),
                );
                prismaService.employee_schedule.findMany.mockResolvedValue([{ id: 12 }]);

                await expect(service.update(branchId, existingClient.id, { name: "새 고객 이름" }))
                    .resolves.toBe(existingClient);

                expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenCalledWith(
                    prismaService,
                    expect.objectContaining({
                        branchId,
                        clientId: existingClient.id,
                        scheduleId: 12,
                        includePast: true,
                        replaceExisting: true,
                    }),
                );
            });

            it("keeps the client update successful when retry intent persistence fails", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                triggerService.syncEmployeeAssignmentRulesForClient.mockResolvedValue(false);
                prismaService.employee_schedule.findMany.mockResolvedValue([{ id: 12 }]);
                messageAutomationIntentService.persistScheduleIntent.mockRejectedValue(
                    new Error("intent store unavailable"),
                );

                await expect(service.update(branchId, existingClient.id, { name: "새 고객 이름" }))
                    .resolves.toBe(existingClient);
            });

            it("does not select schedules or enqueue retry intents after a successful refresh", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                triggerService.syncEmployeeAssignmentRulesForClient.mockResolvedValue(true);

                await service.update(branchId, existingClient.id, { name: "새 고객 이름" });

                expect(prismaService.employee_schedule.findMany).toHaveBeenCalledWith({
                    where: { branchId, clientId: existingClient.id },
                    select: {
                        id: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                    orderBy: { id: "asc" },
                });
                expect(messageAutomationIntentService.persistScheduleIntent).not.toHaveBeenCalled();
            });

            it("should not refresh assignment jobs when an unrelated client field changes", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, existingClient.id, { address: "새 주소" });

                expect(triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
            });

            it("should not refresh assignment jobs when the client name is unchanged", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, existingClient.id, { name: existingClient.name });

                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith(
                    branchId,
                    existingClient.id,
                );
            });

            it("refreshes assignment jobs when a supplied name matches the stale pre-write snapshot", async () => {
                const staleClient = createClientEntity();
                const committedClient = createClientEntity();
                staleClient.name = "이전 이름";
                committedClient.name = "최종 이름";
                findClientByIdUsecase.execute
                    .mockResolvedValueOnce(staleClient)
                    .mockResolvedValueOnce(committedClient);

                await service.update(branchId, staleClient.id, { name: staleClient.name });

                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
                expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith(
                    branchId,
                    staleClient.id,
                );
            });

            it.each([
                ["address", "address"],
                ["phone", "phone"],
                ["type", "type"],
                ["fullPrice", "fullPrice"],
                ["grant", "grant"],
                ["actualPrice", "actualPrice"],
                ["startDate", "startDate"],
                ["endDate", "endDate"],
                ["careCenter", "careCenter"],
                ["birthday", "birthday"],
                ["dueDate", "dueDate"],
                ["birthDate", "birthDate"],
                // serviceStatus: null is no longer written as NULL — it is treated as the
                // date-derived status (rule 고객-04); see "update: a save may not change 예약 전".
                ["eDocId", "eDocId"],
                ["areaId", "areaId"],
            ])("writes explicit null for nullable %s instead of treating it as omission", async (field, dataKey) => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                await service.update(branchId, 1, { [field]: null } as never);

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ [dataKey]: null }),
                }));
            });

            it("writes an explicit null duration for a client whose service period is incomplete", async () => {
                const existingClient = createClientEntity();
                existingClient.startDate = null;
                existingClient.endDate = null;
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, 1, { duration: null });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ duration: null }),
                }));
            });

            it.each(["name", "voucherClient", "breastPump"])(
                "rejects null for non-nullable %s before opening the transaction",
                async (field) => {
                    findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                    await expect(service.update(branchId, 1, { [field]: null } as never))
                        .rejects.toBeInstanceOf(BadRequestException);

                    expect(prismaService.$transaction).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                },
            );

            it("sets birthDate to a parsed Date when a value is provided", async () => {
                // Arrange
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                // Act
                await service.update(branchId, 1, { birthDate: "1995-03-15" });

                // Assert
                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ birthDate: new Date("1995-03-15") }),
                }));
            });

            // A raw `new Date` accepted both of these: a month-only string became
            // the first of that month, and an unparseable one reached Prisma as
            // an Invalid Date and surfaced as a 500. They are bad input, so they
            // have to be rejected before the transaction opens.
            it.each([
                ["a month without a day", "2026-08"],
                ["a day that does not exist", "2026-02-31"],
                ["something that is not a date", "내일"],
            ])("rejects %s rather than guessing at it", async (_label, value) => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                await expect(service.update(branchId, 1, { birthDate: value })).rejects.toBeInstanceOf(
                    BadRequestException,
                );
                await expect(service.update(branchId, 1, { dueDate: value })).rejects.toBeInstanceOf(
                    BadRequestException,
                );

                expect(prismaService.$transaction).not.toHaveBeenCalled();
            });

            // These columns are calendar dates, not instants. A raw `new Date`
            // honours the offset and lands the write on the 14th in UTC.
            it("keeps 출산예정일 on the day the caller submitted, offset or not", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

                await service.update(branchId, 1, { dueDate: "2026-09-15T00:00:00+09:00" });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ dueDate: new Date("2026-09-15T00:00:00.000Z") }),
                }));
            });

            it("omits birthDate from the write when the caller does not send the field", async () => {
                // Arrange
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                // Act
                await service.update(branchId, 1, { name: "New Name" });

                // Assert
                const { data } = prismaService.client.updateMany.mock.calls[0][0];
                expect(data.birthDate).toBeUndefined();
            });

            it("persists the canonical phone identity while preserving display formatting", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                clientRepository.findByPhone.mockResolvedValue(null);

                await service.update(branchId, 1, { phone: "+82 10 9999 0000" });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({
                        phone: "+82 10 9999 0000",
                        phoneNormalized: "01099990000",
                    }),
                }));
            });

            it("preserves explicit null service dates and allows equal dates", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, 1, { startDate: null, endDate: null });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ startDate: null, endDate: null }),
                }));
            });

            it("leaves duration untouched when a date patch leaves the service period incomplete", async () => {
                // duration is authoritative once set: clearing endDate must
                // not silently wipe out the stored session count anymore.
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, 1, { endDate: null });

                const { data } = prismaService.client.updateMany.mock.calls[0][0];
                expect(data.endDate).toBeNull();
                expect(data.duration).toBeUndefined();
            });

            it("accepts a supplied duration smaller than the business-day count and persists it unchanged", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await service.update(branchId, 1, { duration: 1 });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ duration: 1 }),
                }));
            });

            it("persists confirmed weekend-service dates and duration unchanged on update", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
                await service.update(branchId, 1, {
                    startDate: "2026-08-26", endDate: "2026-09-14",
                    duration: 15, allowBusinessDayMismatch: true,
                });
                const { data } = prismaService.client.updateMany.mock.calls[0][0];
                expect(data).toEqual(expect.objectContaining({
                    duration: 15, startDate: new Date("2026-08-26"), endDate: new Date("2026-09-14"),
                }));
                expect(data).not.toHaveProperty("allowBusinessDayMismatch");
            });

            it("rejects a duration that exceeds the business-day count when the existing service period is complete", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await expect(service.update(branchId, 1, { duration: 103 }))
                    .rejects.toMatchObject({
                        status: 400,
                        response: clientProblemResponse("CLIENT_DURATION_OUT_OF_RANGE", "/duration", "OUT_OF_RANGE", "서비스 기간은 1일 이상 102일 이하여야 합니다. (시작일~종료일 영업일 기준)"),
                    });
                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("validates the duration against the branch calendar, loaded fresh, and reuses it in the locked re-check", async () => {
                // The branch adds 2024-03-05 off, so 2024-01-01..2024-06-01 holds 101 sessions, not 102.
                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(createKrBusinessDayCalendar(
                    [...(KOREAN_HOLIDAY_CALENDAR[2024] ?? []), "2024-03-05"],
                    { supportedYears: [2024], version: "branch-test" },
                ));
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await expect(service.update(branchId, 1, { duration: 102 }))
                    .rejects.toMatchObject({
                        status: 400,
                        response: clientProblemResponse("CLIENT_DURATION_OUT_OF_RANGE", "/duration", "OUT_OF_RANGE", "서비스 기간은 1일 이상 101일 이하여야 합니다. (시작일~종료일 영업일 기준)"),
                    });
                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("rejects a non-null duration when a date patch cannot derive a complete period", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await expect(service.update(branchId, 1, { endDate: null, duration: 5 }))
                    .rejects.toMatchObject({
                        status: 400,
                        response: clientProblemResponse("CLIENT_DURATION_NEEDS_SERVICE_PERIOD", "/duration", "REQUIRED", "서비스 기간을 지정하려면 시작일과 종료일이 모두 있어야 합니다."),
                    });
                expect(prismaService.$transaction).not.toHaveBeenCalled();
            });

            it("merges a partial service period with the existing client before rejecting reversed dates", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                await expect(service.update(branchId, 1, { endDate: "2023-12-31" }))
                    .rejects.toMatchObject({
                        status: 400,
                        response: clientProblemResponse("CLIENT_SERVICE_PERIOD_INVALID", "/endDate", "INVALID_VALUE", "서비스 시작일은 종료일보다 늦을 수 없습니다."),
                    });

                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("routes one create and one update pre-write problem through the public problem response", async () => {
                // 지정한 두 원인이 공개 계약 경로(mapHttpProblem → sendProblemResponse → normalizeApiError)를
                // 온전히 통과하는지 확인한다. 사유 코드와 포인터는 새 계약의 정체성이다.
                const createException: unknown = await service.create(branchId, {
                    name: "Invalid Period",
                    startDate: "2026-07-18",
                    endDate: "2026-07-17",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                }).catch((error: unknown) => error);
                findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
                const updateException: unknown = await service.update(branchId, 1, { name: null } as never)
                    .catch((error: unknown) => error);

                for (const locale of ["ko-KR", "en-US"] as const) {
                    const requestId = `test-client-problem-${locale}`;
                    const bodies: unknown[] = [];
                    const mapped = [createException, updateException].map((candidate) => {
                        const responseStub = {
                            locals: { errorRequestId: requestId },
                            setHeader: jest.fn(),
                            status: jest.fn().mockReturnThis(),
                            json: jest.fn(),
                        };
                        const problem = mapHttpProblem(candidate,
                            { method: "POST", acceptsLanguages: () => locale } as unknown as Request,
                            responseStub as unknown as Response);
                        if (!problem) throw new Error("Expected a registered client problem");
                        sendProblemResponse(responseStub as unknown as Response, problem);
                        expect(responseStub.status).toHaveBeenCalledWith(400);
                        expect(responseStub.setHeader).toHaveBeenCalledWith("Content-Type", "application/problem+json");
                        expect(responseStub.setHeader).toHaveBeenCalledWith("Content-Language", locale);
                        expect(responseStub.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
                        expect(responseStub.setHeader).toHaveBeenCalledWith("X-Request-Id", requestId);
                        bodies.push(responseStub.json.mock.calls[0]?.[0]);
                        return problem;
                    });

                    expect(mapped[0]).toMatchObject({
                        code: "CLIENT_SERVICE_PERIOD_INVALID", status: 400, requestId, params: {},
                        outcome: "NOT_APPLIED",
                        detail: PROBLEM_CATALOG.CLIENT_SERVICE_PERIOD_INVALID.detail[locale],
                        recovery: { action: "NONE", retry: { mode: "NEVER" } },
                        errors: [expect.objectContaining({ pointer: "/endDate", code: "INVALID_VALUE", location: "body" })],
                    });
                    expect(mapped[1]).toMatchObject({
                        code: "VALIDATION_FAILED", status: 400, requestId, params: {},
                        outcome: "NOT_APPLIED",
                        detail: PROBLEM_CATALOG.VALIDATION_FAILED.detail[locale],
                        recovery: { action: "NONE", retry: { mode: "NEVER" } },
                        errors: [expect.objectContaining({ pointer: "/name", code: "REQUIRED", location: "body" })],
                    });

                    const normalized = normalizeApiError(
                        { response: { status: 400, data: bodies[0] } },
                        { operation: "mutation", locale },
                    );
                    expect(normalized).toMatchObject({ verified: true, outcome: "NOT_APPLIED", problem: { requestId } });
                    expect(normalized.message).toBe(PROBLEM_CATALOG.CLIENT_SERVICE_PERIOD_INVALID.detail[locale]);

                    const serialized = JSON.stringify(bodies);
                    // 커털로그가 공개 메시지를 공급한다: 각 본문은 로캘별 정본 문구를 담는다.
                    expect(serialized).toContain(PROBLEM_CATALOG.CLIENT_SERVICE_PERIOD_INVALID.detail[locale]);
                    for (const privateValue of ["2026-07-18", "2026-07-17", "Invalid Period", "name null"]) {
                        expect(serialized).not.toContain(privateValue);
                    }
                }
            });

            it("routes the duplicate-phone conflict through the public problem response", async () => {
                clientRepository.findByPhone.mockResolvedValue(createClientEntity());
                const exception: unknown = await service.create(branchId, {
                    name: "Duplicate Phone",
                    phone: "010-1234-5678",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                }).catch((error: unknown) => error);

                for (const locale of ["ko-KR", "en-US"] as const) {
                    const requestId = `test-client-conflict-${locale}`;
                    const responseStub = {
                        locals: { errorRequestId: requestId },
                        setHeader: jest.fn(),
                        status: jest.fn().mockReturnThis(),
                        json: jest.fn(),
                    };
                    const problem = mapHttpProblem(exception,
                        { method: "POST", acceptsLanguages: () => locale } as unknown as Request,
                        responseStub as unknown as Response);
                    if (!problem) throw new Error("Expected a registered client conflict");
                    sendProblemResponse(responseStub as unknown as Response, problem);
                    expect(responseStub.status).toHaveBeenCalledWith(409);
                    expect(responseStub.setHeader).toHaveBeenCalledWith("Content-Type", "application/problem+json");
                    expect(problem).toMatchObject({
                        code: "CLIENT_PHONE_ALREADY_REGISTERED", status: 409, requestId, params: {},
                        outcome: "NOT_APPLIED",
                        detail: PROBLEM_CATALOG.CLIENT_PHONE_ALREADY_REGISTERED.detail[locale],
                        recovery: { action: "NONE", retry: { mode: "NEVER" } },
                        errors: [expect.objectContaining({ pointer: "/phone", code: "INVALID_VALUE", location: "body" })],
                    });

                    const body = responseStub.json.mock.calls[0]?.[0];
                    const normalized = normalizeApiError(
                        { response: { status: 409, data: body } },
                        { operation: "mutation", locale },
                    );
                    expect(normalized).toMatchObject({ verified: true, outcome: "NOT_APPLIED", problem: { requestId } });
                    expect(normalized.message).toBe(PROBLEM_CATALOG.CLIENT_PHONE_ALREADY_REGISTERED.detail[locale]);
                    // 재사용 대상 고객 id는 공개 페이로드에 남지 않는다.
                    expect(JSON.stringify(body)).not.toContain("clientId");
                }
            });

            describe("ready contract identity on client save", () => {
                const arrangeDocument = (
                    clientId: number | null,
                    detailPayload: unknown,
                    lockedClient: ReturnType<typeof lockedClientRow> = lockedClientRow(createClientEntity()),
                    statusType = "060",
                ) => {
                    prismaService.client.findUnique.mockResolvedValue(lockedClient);
                    const doc = {
                        id: 12,
                        documentId: "DOC-IDENTITY",
                        clientId,
                        branchId,
                        customerPhone: "01012345678",
                        statusType,
                        voidedAt: null as Date | null,
                        detailPayload,
                        detailSourceUpdatedDate: new Date("2026-09-01T00:00:00Z"),
                        detailSyncedAt: new Date("2026-09-01T00:01:00Z"),
                    };
                    prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                        where.syncStatus?.not ? [] : [doc]);
                    prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 1 });
                    prismaService.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
                        query.sql.includes("UNION") ? []
                            : query.sql.includes("eformsign_doc AS doc") ? [{ id: 12 }] : [{ id: 1 }]);
                    return doc;
                };

                it.each([
                    ["different name", matchingContractDetail("Other Client"), "900101", null],
                    ["different birthday", matchingContractDetail("Test Client", "1990-01-02"), "900101", null],
                    ["missing saved birthday", matchingContractDetail(), null, null],
                    ["missing detail", null, "900101", null],
                    ["another owner with matching identity", matchingContractDetail(), "900101", 99],
                ])("silently leaves a ready document unchanged for %s", async (_label, detail, birthday, owner) => {
                    const client = createClientEntity();
                    client.birthday = birthday;
                    findClientByIdUsecase.execute.mockResolvedValue(client);
                    const doc = arrangeDocument(owner, detail);
                    const before = { ...doc };

                    await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                    expect(doc).toEqual(before);
                    expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.$transaction).not.toHaveBeenCalled();
                    expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
                    expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
                    expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
                    expect(client.eDocId).toBeNull();
                });

                it.each([null, 1])("keeps matching/unassigned or already-owned behavior (owner %s)", async (owner) => {
                    const client = createClientEntity();
                    findClientByIdUsecase.execute.mockResolvedValue(client);
                    arrangeDocument(owner, owner === null ? matchingContractDetail() : null);

                    await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                    expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(owner === null ? 1 : 0);
                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { id: client.id, branchId },
                        data: { eDocId: "DOC-IDENTITY" },
                    });
                    expect(client.eDocId).toBe("DOC-IDENTITY");
                    expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
                });

                it.each([
                    ["Other Client", "Test Client", true],
                    ["Test Client", "Other Client", false],
                ])("compares the saved name (%s -> %s)", async (oldName, savedName, linked) => {
                    const stale = createClientEntity();
                    stale.name = oldName;
                    const saved = createClientEntity();
                    saved.name = savedName;
                    findClientByIdUsecase.execute.mockResolvedValueOnce(stale).mockResolvedValue(saved);
                    arrangeDocument(null, matchingContractDetail(), lockedClientRow(saved));

                    await expect(service.update(branchId, stale.id, { name: savedName })).resolves.toBe(saved);

                    expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(linked ? 1 : 0);
                    const pointerWrites = prismaService.client.updateMany.mock.calls.filter(([args]) =>
                        args.data.eDocId !== undefined);
                    expect(pointerWrites).toHaveLength(linked ? 1 : 0);
                    expect(saved.eDocId).toBe(linked ? "DOC-IDENTITY" : null);
                    expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
                });

                it.each([
                    ["1990-01-02", "1990-01-01", true],
                    ["1990-01-01", "1990-01-02", false],
                ])("compares the saved birthday (%s -> %s)", async (oldBirthday, savedBirthday, linked) => {
                    const stale = createClientEntity();
                    stale.birthday = oldBirthday;
                    const saved = createClientEntity();
                    saved.birthday = savedBirthday;
                    findClientByIdUsecase.execute.mockResolvedValueOnce(stale).mockResolvedValue(saved);
                    arrangeDocument(null, matchingContractDetail(), lockedClientRow(saved));

                    await expect(service.update(branchId, stale.id, { birthday: savedBirthday })).resolves.toBe(saved);

                    expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(linked ? 1 : 0);
                    expect(prismaService.client.updateMany.mock.calls.filter(([args]) =>
                        args.data.eDocId !== undefined)).toHaveLength(linked ? 1 : 0);
                    expect(saved.eDocId).toBe(linked ? "DOC-IDENTITY" : null);
                });

                describe("voided ready contracts on client save", () => {
                    const voidedAt = new Date("2026-10-01T00:00:00Z");

                    it.each([null, "EXISTING-POINTER"])("keeps pointer %s when the newest owned contract is voided without falling back", async (pointer) => {
                        const client = createClientEntity();
                        client.eDocId = pointer;
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const older = arrangeDocument(client.id, null);
                        const newest = { ...older, id: 11, documentId: "DOC-VOIDED", voidedAt };
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? [] : [newest, older]);

                        await service.update(branchId, client.id, {});

                        expect(prismaService.$transaction).not.toHaveBeenCalled();
                        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                        expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                        expect(client.eDocId).toBe(pointer);
                    });

                    it("reassigns only non-voided unlinked rows without promoting the older contract", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const older = arrangeDocument(null, matchingContractDetail());
                        const newest = { ...older, id: 11, documentId: "DOC-VOIDED", voidedAt };
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? [] : where.id ? [older] : [newest, older]);

                        await service.update(branchId, client.id, {});

                        expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                            where: expect.objectContaining({ id: { in: [older.id] } }),
                        }));
                        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                        expect(client.eDocId).toBeNull();
                    });

                    it("filters another owner's voided newest document before choosing this client's live pointer", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const older = arrangeDocument(client.id, null);
                        const newest = { ...older, id: 11, documentId: "DOC-OTHER", clientId: 99, voidedAt };
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? [] : where.id ? [older] : [newest, older]);

                        await service.update(branchId, client.id, {});

                        expect(client.eDocId).toBe(older.documentId);
                        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                            where: { id: client.id, branchId }, data: { eDocId: older.documentId },
                        });
                    });

                    it.each([null, 1])("writes nothing and logs failure when owner %s's candidate becomes voided under lock", async (owner) => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const doc = arrangeDocument(owner, matchingContractDetail());
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? [] : where.id ? [{ ...doc, voidedAt }] : [doc]);
                        const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();
                        try {
                            await service.update(branchId, client.id, {});

                            expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                            expect(client.eDocId).toBeNull();
                            expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"));
                        } finally {
                            errorLog.mockRestore();
                        }
                    });

                    it("does not link a voided not-ready candidate through the existing-only usecase", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const document = { id: 13, documentId: "DOC-VOIDED-PARTIAL", branchId, voidedAt };
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? [document] : []);
                        const findUnique = jest.fn().mockResolvedValue(document);
                        const usecase = new LinkMirroredEformsignDocByPhoneUsecase(
                            { ...prismaService, eformsign_doc: { ...prismaService.eformsign_doc, findUnique } } as unknown as PrismaService,
                            configService as unknown as ConfigService,
                            systemSettingService as unknown as SystemSettingService,
                            holidayCalendar,
                        );
                        linkMirroredDocumentByPhoneUsecase.execute.mockImplementation(usecase.execute.bind(usecase));

                        await service.update(branchId, client.id, {});

                        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith(document.documentId, {
                            existingClientId: client.id, existingClientBranchId: branchId, linkExistingOnly: true,
                        });
                        expect(await linkMirroredDocumentByPhoneUsecase.execute.mock.results[0]!.value).toBe("skipped");
                        expect(findUnique).toHaveBeenCalled();
                        expect(prismaService.$transaction).not.toHaveBeenCalled();
                        expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                        expect(client.eDocId).toBeNull();
                    });
                });

                describe("계약-05: only an allowed document status is linked", () => {
                    it.each(["001", "011", "042", "080"])(
                        "does not link an unlinked document in status %s even when the identity matches",
                        async (statusType) => {
                            const client = createClientEntity();
                            findClientByIdUsecase.execute.mockResolvedValue(client);
                            arrangeDocument(null, matchingContractDetail(), lockedClientRow(client), statusType);

                            await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                            expect(prismaService.$transaction).not.toHaveBeenCalled();
                            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                            expect(client.eDocId).toBeNull();
                        },
                    );

                    it.each(["060", "003", "040", "045", "071"])(
                        "links an unlinked document in status %s",
                        async (statusType) => {
                            const client = createClientEntity();
                            findClientByIdUsecase.execute.mockResolvedValue(client);
                            arrangeDocument(null, matchingContractDetail(), lockedClientRow(client), statusType);

                            await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                            expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
                            expect(client.eDocId).toBe("DOC-IDENTITY");
                        },
                    );

                    it("keeps a document already linked to the client in status 080 as the pointer target", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        arrangeDocument(client.id, null, lockedClientRow(client), "080");

                        await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                        // Nothing is reassigned (it is already this client's) and the locked
                        // document SELECT carries no status condition that would make this throw.
                        expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                            where: { id: client.id, branchId },
                            data: { eDocId: "DOC-IDENTITY" },
                        });
                        const documentLock = prismaService.$queryRaw.mock.calls
                            .map(([query]) => query as Prisma.Sql)
                            .find((query) => query.sql.includes("eformsign_doc AS doc") && query.sql.includes("FOR UPDATE"))!;
                        expect(documentLock).toBeDefined();
                        expect(documentLock.sql).toContain("doc.status_type NOT IN ('047', '049', '099')");
                        expect(documentLock.sql).not.toContain("'060'");
                        expect(client.eDocId).toBe("DOC-IDENTITY");
                    });

                    it("writes nothing when the document is 080 in the locked re-read although eligible in the unlocked read", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        const doc = arrangeDocument(null, matchingContractDetail(), lockedClientRow(client), "060");
                        prismaService.eformsign_doc.findMany.mockImplementation(async ({ where }) =>
                            where.syncStatus?.not ? []
                                : where.id ? [{ ...doc, statusType: "080" }] : [doc]);
                        const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();

                        try {
                            await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                            expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                            expect(client.eDocId).toBeNull();
                            expect(errorLog).toHaveBeenCalledWith(
                                expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"),
                            );
                        } finally {
                            errorLog.mockRestore();
                        }
                    });
                });

                describe("the locked client's identity is re-read under the lock", () => {
                    it.each([
                        ["birthday", { birthday: "1990-01-02" }],
                        ["name", { name: "Other Client" }],
                        ["phone", { phone: "010-9999-9999" }],
                        ["missing row", null],
                    ])("writes nothing when the locked client's %s differs from the caller's snapshot", async (_label, change) => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        arrangeDocument(
                            null,
                            matchingContractDetail(),
                            change === null ? (null as never) : lockedClientRow(client, change),
                        );
                        const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();

                        try {
                            await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                            expect(prismaService.client.findUnique).toHaveBeenCalledWith({
                                where: { id: client.id },
                                select: change === null ? { eDocId: true } : { phone: true, name: true, birthday: true },
                            });
                            expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                            expect(client.eDocId).toBeNull();
                            expect(errorLog).toHaveBeenCalledWith(
                                expect.stringContaining("[CLIENT_CONTRACT_PHONE_LINK_FAILED]"),
                            );
                        } finally {
                            errorLog.mockRestore();
                        }
                    });

                    it("links as before when the locked client still matches", async () => {
                        const client = createClientEntity();
                        findClientByIdUsecase.execute.mockResolvedValue(client);
                        arrangeDocument(null, matchingContractDetail(), lockedClientRow(client));

                        await expect(service.update(branchId, client.id, {})).resolves.toBe(client);

                        expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledTimes(1);
                        expect(client.eDocId).toBe("DOC-IDENTITY");
                    });
                });
            });

            it("links matching contracts by the effective phone after client information is updated", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.eformsign_doc.updateMany.mockResolvedValue({ count: 1 });
                prismaService.client.findUnique.mockResolvedValue(lockedClientRow(existingClient));
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    {
                        id: 12,
                        documentId: "DOC-AFTER-UPDATE",
                        clientId: null,
                        branchId: null,
                        statusType: "060",
                        voidedAt: null,
                        stepRecipientSms: "제공기관 010 9999 9999",
                        customerPhone: "01012345678",
                        detailPayload: matchingContractDetail(),
                    },
                ]);
                prismaService.client.findMany.mockResolvedValue([{
                    id: existingClient.id,
                    branchId,
                    phone: existingClient.phone,
                }]);

                // A no-op save is an explicit, targeted local-DB reconciliation.
                const result = await service.update(branchId, existingClient.id, {});

                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
                expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledWith(
                    expect.objectContaining({
                        where: expect.objectContaining({
                            serviceRecordCaseId: null,
                            OR: [
                                { customerPhone: "01012345678" },
                                {
                                    customerPhone: null,
                                    stepRecipientSms: { contains: "5678" },
                                },
                            ],
                            AND: expect.arrayContaining([
                                {
                                    OR: [
                                        { branchId },
                                        { branchId: null, clientId: null },
                                    ],
                                },
                            ]),
                        }),
                    }),
                );
                expect(prismaService.eformsign_doc.updateMany).toHaveBeenCalledWith({
                    where: {
                        id: { in: [12] },
                        permanentPurgeRequestedAt: null,
                        AND: ELIGIBLE_LINK_STATE,
                        syncStatus: "ready",
                        detailSourceUpdatedDate: { not: null },
                        detailSyncedAt: { not: null },
                        OR: [
                            { branchId },
                            { branchId: null, clientId: null },
                        ],
                    },
                    data: {
                        branchId,
                        clientId: existingClient.id,
                        documentKind: "contract",
                    },
                });
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: {
                        id: existingClient.id,
                        branchId,
                    },
                    data: { eDocId: "DOC-AFTER-UPDATE" },
                });
                // The default raw-query double reports clients 9-12 as owners/pointers: they are
                // released from the moving document before the target takes the pointer.
                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(2);
                expect(prismaService.client.updateMany).toHaveBeenNthCalledWith(1, {
                    where: {
                        id: { in: expect.arrayContaining([9, 10, 11, 12]) },
                        branchId,
                        eDocId: { in: ["DOC-AFTER-UPDATE"] },
                    },
                    data: { eDocId: null },
                });
                expect(result.eDocId).toBe("DOC-AFTER-UPDATE");
                expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
                expect(documentSnapshotService.bumpCompanyEpoch).toHaveBeenCalledTimes(1);
            });

            it("does not claim a branchless contract when the phone belongs to clients in multiple branches", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    {
                        id: 12,
                        documentId: "DOC-AMBIGUOUS",
                        clientId: null,
                        branchId: null,
                        stepRecipientSms: "고객 010-1234-5678",
                        customerPhone: "01012345678",
                        detailPayload: matchingContractDetail(),
                    },
                ]);
                prismaService.client.findMany.mockResolvedValue([
                    {
                        id: existingClient.id,
                        branchId,
                        phone: existingClient.phone,
                    },
                    {
                        id: 22,
                        branchId: "org-2",
                        phone: "+82 10 1234 5678",
                    },
                ]);

                const result = await service.update(branchId, existingClient.id, {});

                expect(prismaService.eformsign_doc.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(result.eDocId).toBeNull();
            });

            it("treats an empty update as relink-only even when lifecycle reconciliation would fail", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                serviceRecordLifecycleService.ensureAllForClient.mockRejectedValue(
                    new NotFoundException("Client not found"),
                );

                await expect(service.update(branchId, existingClient.id, {})).resolves.toBe(existingClient);

                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalled();
                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
                expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            });

            it("returns a semantic not-found error when the scoped client does not exist", async () => {
                findClientByIdUsecase.execute.mockResolvedValue(null);

                await expect(service.update(branchId, 999, {})).rejects.toBeInstanceOf(NotFoundException);

                expect(prismaService.eformsign_doc.findMany).not.toHaveBeenCalled();
                expect(prismaService.$transaction).not.toHaveBeenCalled();
            });

            it("does not resolve a service date update before scheduled jobs are recalculated", async () => {
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();
                const syncCompletion = createDeferred();
                const syncStarted = createDeferred();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                updateClientUsecase.execute.mockResolvedValue(updatedClient);
                triggerService.syncClientRulesForClient.mockImplementation(() => {
                    syncStarted.resolve();
                    return syncCompletion.promise;
                });

                let resolved = false;
                const update = service.update(branchId, 1, { endDate: "2026-08-01" });
                void update.then(() => {
                    resolved = true;
                });

                await syncStarted.promise;
                await Promise.resolve();
                expect(resolved).toBe(false);

                syncCompletion.resolve();
                await expect(update).resolves.toBe(existingClient);
            });
        });

        describe("service-record link recovery after a customer save", () => {
            const startDate = new Date("2026-11-02T00:00:00Z");
            const endDate = new Date("2026-11-30T00:00:00Z");
            const bookingConfirmedAt = new Date("2026-01-01");
            type Inputs = { serviceStatus: string | null; startDate: Date | null; endDate: Date | null };
            const before: Inputs = { serviceStatus: "pre_booking", startDate, endDate: null };
            const waiting: Inputs = { serviceStatus: "waiting", startDate, endDate };

            beforeEach(() => jest.useFakeTimers({ now: new Date("2026-10-30T00:00:00Z") }));
            afterEach(() => jest.useRealTimers());

            function arrange(previous: Inputs, next: Inputs) {
                const beforeClient = Object.assign(createClientEntity(), { ...previous, bookingConfirmedAt });
                const afterClient = Object.assign(createClientEntity(), { ...next, bookingConfirmedAt });
                findClientByIdUsecase.execute.mockImplementation(async () =>
                    prismaService.client.updateMany.mock.calls.length ? afterClient : beforeClient);
                const events: string[] = [];
                prismaService.$transaction.mockImplementation(async (callback: (tx: unknown) => unknown) => {
                    const result = await callback(prismaService);
                    events.push("commit");
                    return result;
                });
                serviceRecordLinkService.recordClientTransitionInTransaction.mockImplementation(async () => { events.push("record"); });
                serviceRecordLinkService.recheckClientRecovery.mockImplementation(async () => { events.push("recheck"); });
                return { events, afterClient };
            }

            it.each(["pre_booking", null])("records the observed %s exit inside the write and rechecks after commit", async serviceStatus => {
                const { events } = arrange({ ...before, serviceStatus }, waiting);

                await service.update(branchId, 1, { endDate: "2026-11-30" });

                expect(serviceRecordLinkService.recordClientTransitionInTransaction).toHaveBeenCalledWith(
                    prismaService, branchId, 1, expect.objectContaining({ serviceStatus, bookingConfirmedAt, endDate: null }),
                );
                expect(serviceRecordLinkService.recheckClientRecovery).toHaveBeenCalledWith(branchId, 1);
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
                expect(events).toEqual(["record", "commit", "recheck"]);
            });

            it.each([
                [before, { ...waiting, endDate: null }],
                [before, before],
                [waiting, waiting],
                [before, { ...waiting, serviceStatus: "terminated" }],
            ])("keeps an ineligible save out of the post-commit recheck", async (previous, next) => {
                arrange(previous, next);

                await service.update(branchId, 1, { name: "새 고객 이름" });

                expect(serviceRecordLinkService.recheckClientRecovery).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            });

            it("classifies an attachment made while 예약 전 before rechecking the transition", async () => {
                arrange(before, waiting);
                prismaService.employee_schedule.findFirst.mockResolvedValue({ id: 10, clientId: 1, primaryEmployeeId: 5, secondaryEmployeeId: null });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                serviceRecordLinkService.observeAssignmentInTransaction.mockResolvedValue(true);

                await service.update(branchId, 1, { endDate: "2026-11-30", primaryEmployeeId: 7 });

                expect(serviceRecordLinkService.observeAssignmentInTransaction).toHaveBeenCalledWith(prismaService, branchId, 20);
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.recheckClientRecovery).toHaveBeenCalledWith(branchId, 1);
            });

            it("keeps the save successful when the post-commit recheck fails", async () => {
                const { afterClient } = arrange(before, waiting);
                serviceRecordLinkService.recheckClientRecovery.mockRejectedValueOnce(new Error("recheck unavailable"));
                const logError = jest.spyOn((service as unknown as { logger: { error: (message: string) => void } }).logger, "error")
                    .mockImplementation(() => undefined);

                await expect(service.update(branchId, 1, { endDate: "2026-11-30" })).resolves.toBe(afterClient);
                expect(logError).toHaveBeenCalledWith(expect.stringContaining("recheck unavailable"));
            });
        });

        describe("given existing client and primary employee change", () => {
            it("discovers historical schedules before locking the case or writing a replacement", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findMany.mockResolvedValue([
                    { id: 1, primaryEmployeeId: 1, secondaryEmployeeId: null },
                    { id: 10, primaryEmployeeId: 3, secondaryEmployeeId: null },
                ]);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: existingClient.id,
                    primaryEmployeeId: 3,
                    secondaryEmployeeId: null,
                });
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: existingClient.id });

                await service.update(branchId, existingClient.id, { primaryEmployeeId: 4 });

                expect(prismaService.employee_schedule.findMany).toHaveBeenCalledWith({
                    where: { branchId, clientId: existingClient.id },
                    select: {
                        id: true,
                        primaryEmployeeId: true,
                        secondaryEmployeeId: true,
                    },
                    orderBy: { id: "asc" },
                });
                expect(prismaService.employee_schedule.create).toHaveBeenCalled();
            });

            it("should mark old schedule as replaced and create new schedule", async () => {
                // Arrange
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();

                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                // Mock findFirst to return current schedule with a different employee
                prismaService.employee_schedule.findFirst.mockResolvedValue({ 
                    id: 10, 
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: null,
                });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                updateClientUsecase.execute.mockResolvedValue(updatedClient);

                // Act
                await service.update(branchId, 1, { primaryEmployeeId: 7 });

                // Assert
                // Should lookup current schedule by clientId
                expect(prismaService.employee_schedule.findFirst).toHaveBeenCalledWith({
                    where: { clientId: 1, branchId: "org-1", replaced: false },
                    orderBy: { id: 'desc' },
                });
                // Mark old schedule as replaced
                expect(prismaService.employee_schedule.update).toHaveBeenCalledWith({
                    where: { id: 10 },
                    data: { replaced: true, endDate: expect.any(Date) },
                });
                // Create new schedule with clientId
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: 1,
                        primaryEmployeeId: 7,
                        replaced: false,
                    }),
                });
                expect(serviceRecordLinkService.revoke).toHaveBeenCalledWith(10);
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(20);
            });

            const arrangeReplacement = (currentScheduleStartDate: Date) => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: null,
                    startDate: currentScheduleStartDate,
                });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                updateClientUsecase.execute.mockResolvedValue(createClientEntity());
            };

            const writtenPeriods = () => ({
                outgoingEndDate: prismaService.employee_schedule.update.mock.calls[0][0].data.endDate as Date,
                incoming: prismaService.employee_schedule.create.mock.calls[0][0].data as {
                    startDate: Date;
                    endDate: Date;
                },
            });

            // Regression: the incoming schedule used to inherit the client's contract start,
            // so every past provider appeared to have started on the contract's first day.
            it("starts the incoming schedule on the handover day, not the contract start", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2024-03-15T01:00:00.000Z"));
                try {
                    arrangeReplacement(new Date("2024-01-01T00:00:00.000Z"));

                    await service.update(branchId, 1, { primaryEmployeeId: 7 });

                    const { outgoingEndDate, incoming } = writtenPeriods();
                    expect(incoming.startDate).not.toEqual(new Date("2024-01-01T00:00:00.000Z"));
                    // The handover day is shared: the outgoing row ends where the incoming row starts.
                    expect(incoming.startDate).toEqual(outgoingEndDate);
                    expect(incoming.endDate).toEqual(new Date("2024-06-01"));
                } finally {
                    jest.useRealTimers();
                }
            });

            it("dates an assignment-edit handover by the KST day across the KST midnight boundary", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T16:33:00.000Z"));
                try {
                    arrangeReplacement(new Date("2026-01-01T00:00:00.000Z"));

                    await service.update(branchId, 1, { primaryEmployeeId: 7 });

                    const { outgoingEndDate, incoming } = writtenPeriods();
                    expect(outgoingEndDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                    expect(incoming.startDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                } finally {
                    jest.useRealTimers();
                }
            });

            it("keeps the same KST day one minute before KST midnight on an assignment edit", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T14:59:00.000Z"));
                try {
                    arrangeReplacement(new Date("2026-01-01T00:00:00.000Z"));

                    await service.update(branchId, 1, { primaryEmployeeId: 7 });

                    const { outgoingEndDate, incoming } = writtenPeriods();
                    expect(outgoingEndDate).toEqual(new Date("2026-10-17T00:00:00.000Z"));
                    expect(incoming.startDate).toEqual(new Date("2026-10-17T00:00:00.000Z"));
                } finally {
                    jest.useRealTimers();
                }
            });

            it("does not write an inverted range when the contract has already ended", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-09-02T01:00:00.000Z"));
                try {
                    arrangeReplacement(new Date("2024-01-01T00:00:00.000Z"));

                    await service.update(branchId, 1, { primaryEmployeeId: 7 });

                    const { incoming } = writtenPeriods();
                    expect(incoming.startDate.getTime()).toBeLessThanOrEqual(incoming.endDate.getTime());
                    // Pulled up to the handover day rather than extended by a default service period.
                    expect(incoming.endDate).toEqual(incoming.startDate);
                } finally {
                    jest.useRealTimers();
                }
            });

            it("keeps the contract period for a first assignment", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2024-03-15T01:00:00.000Z"));
                try {
                    findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
                    prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                    prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                    updateClientUsecase.execute.mockResolvedValue(createClientEntity());

                    await service.update(branchId, 1, { primaryEmployeeId: 7 });

                    const incoming = prismaService.employee_schedule.create.mock.calls[0][0].data;
                    expect(incoming.startDate).toEqual(new Date("2024-01-01"));
                    expect(incoming.endDate).toEqual(new Date("2024-06-01"));
                    expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                } finally {
                    jest.useRealTimers();
                }
            });

            it("keeps service-record access for the old assignment when replacement creation fails", async () => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: null,
                });
                prismaService.employee_schedule.create.mockRejectedValue(new Error("schedule insert failed"));

                await expect(
                    service.update(branchId, 1, { primaryEmployeeId: 7 }),
                ).rejects.toThrow("schedule insert failed");

                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
                expect(updateClientUsecase.execute).not.toHaveBeenCalled();
            });

            it("should NOT create new schedule if same employee is selected", async () => {
                // Arrange
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();

                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                // Mock findFirst to return current schedule with the SAME employee
                prismaService.employee_schedule.findFirst.mockResolvedValue({ 
                    id: 10, 
                    clientId: 1,
                    primaryEmployeeId: 7,
                    secondaryEmployeeId: null,
                });
                updateClientUsecase.execute.mockResolvedValue(updatedClient);

                // Act
                await service.update(branchId, 1, { primaryEmployeeId: 7 });

                // Assert
                // Should lookup current schedule
                expect(prismaService.employee_schedule.findFirst).toHaveBeenCalled();
                // Should NOT mark old schedule as replaced or create new schedule
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            });
        });

        describe("given non-existent client", () => {
            it("should reject with the public RESOURCE_NOT_FOUND problem body", async () => {
                // Arrange
                findClientByIdUsecase.execute.mockResolvedValue(null);

                // Act & Assert
                const error: unknown = await service.update(branchId, 999, { name: "New Name" })
                    .catch((caught: unknown) => caught);
                expect(error).toBeInstanceOf(NotFoundException);
                expect((error as NotFoundException).getResponse()).toEqual({
                    code: "RESOURCE_NOT_FOUND",
                    params: {},
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                    message: "고객을 찾을 수 없습니다.",
                });
            });
        });

        describe("given secondary employee being added", () => {
            it("should create new schedule with secondary employee", async () => {
                // Arrange
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();

                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                // No existing schedule
                prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                prismaService.employee_schedule.create.mockResolvedValue({ id: 21, clientId: 1 });
                updateClientUsecase.execute.mockResolvedValue(updatedClient);

                // Act
                await service.update(branchId, 1, { primaryEmployeeId: 5, secondaryEmployeeId: 8 });

                // Assert
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: 1,
                        primaryEmployeeId: 5,
                        secondaryEmployeeId: 8,
                        replaced: false,
                    }),
                });
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(21);
            });
        });

        describe("given secondary employee being removed", () => {
            it("should mark old schedule as replaced and create new schedule without secondary", async () => {
                // Arrange
                const existingClient = createClientEntity();
                const updatedClient = createClientEntity();

                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                // Current schedule has secondary employee
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 15,
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 6,
                });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                updateClientUsecase.execute.mockResolvedValue(updatedClient);

                // Act
                await service.update(branchId, 1, { secondaryEmployeeId: null });

                // Assert
                expect(prismaService.employee_schedule.update).toHaveBeenCalledWith({
                    where: { id: 15 },
                    data: { replaced: true, endDate: expect.any(Date) },
                });
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: 1,
                        primaryEmployeeId: 5,
                        secondaryEmployeeId: null,
                    }),
                });
                expect(serviceRecordLinkService.revoke).toHaveBeenCalledWith(15);
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(20);
            });
        });

        describe("phone collision guard", () => {
            it("rejects updating a client's phone to one already used by another client in the branch", async () => {
                // Arrange
                const existingClient = createClientEntity(); // id = 1
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);

                // Another client (id = 2) already holds that phone
                const otherClient = new ClientEntity(
                    2, "Other Client", "Other Address", "010-1234-5678",
                    "A형", 15, "100000", "50000", "50000",
                    new Date("2024-01-01"), new Date("2024-06-01"),
                    false, true, "900101", "pending", false, null,
                );
                clientRepository.findByPhone.mockResolvedValue(otherClient);

                // Act & Assert
                await expect(
                    service.update(branchId, 1, { phone: "010-1234-5678" }),
                ).rejects.toMatchObject({
                    status: 409,
                    response: clientProblemResponse("CLIENT_PHONE_ALREADY_REGISTERED", "/phone", "INVALID_VALUE", "같은 전화번호의 고객이 이미 등록되어 있습니다."),
                });

                // No DB writes should have occurred
                expect(updateClientUsecase.execute).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            });

            it("allows update when the matching client is the same record (self)", async () => {
                // Arrange
                const existingClient = createClientEntity(); // id = 1
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                updateClientUsecase.execute.mockResolvedValue(existingClient);

                // findByPhone returns the same client (id = 1) — keeping own phone
                clientRepository.findByPhone.mockResolvedValue(existingClient);

                // Act
                await service.update(branchId, 1, { phone: "010-1234-5678" });

                // Assert: update proceeded
                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
            });

            it("allows update when no other client has that phone", async () => {
                // Arrange
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                updateClientUsecase.execute.mockResolvedValue(existingClient);

                // findByPhone returns null — no collision
                clientRepository.findByPhone.mockResolvedValue(null);

                // Act
                await service.update(branchId, 1, { phone: "010-9999-0000" });

                // Assert: update proceeded
                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
            });
        });

        describe("required end-date decisions", () => {
            const endDate = "2026-05-06";
            const flagged = { endDate, requireEndDateDecision: true };
            const required = { status: 409, response: { code: "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED" } };
            const beforeStoredStart = { ...flagged, endDate: "2026-04-02" };
            const invalidPeriod = {
                status: 400,
                response: {
                    code: "CLIENT_SERVICE_PERIOD_INVALID",
                    params: {},
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                    errors: [{
                        pointer: "/endDate",
                        code: "INVALID_VALUE",
                        detail: "서비스 시작일은 종료일보다 늦을 수 없습니다.",
                        location: "body",
                    }],
                    message: "서비스 시작일은 종료일보다 늦을 수 없습니다.",
                },
            };
            let client: ClientEntity;
            let lockedClient: Pick<ClientEntity, "startDate" | "endDate" | "duration"> & { branchId: string };
            let requiresDecisionInTransaction: jest.Mock;
            let resolveInTransaction: jest.Mock;
            let withEndDateChange: ClientService;

            beforeEach(() => {
                client = createClientEntity();
                client.startDate = new Date("2026-04-03");
                client.endDate = new Date("2026-04-30");
                client.duration = 20;
                client.phone = null;
                lockedClient = { ...client, branchId };
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.client.findUnique.mockResolvedValue(lockedClient);
                requiresDecisionInTransaction = jest.fn().mockResolvedValue(true);
                resolveInTransaction = jest.fn().mockResolvedValue({
                    kind: "EXTEND", startDate: null, startDateChangeDecision: null, sessionCounts: new Map(),
                });
                const endDateChange = { requiresDecisionInTransaction, resolveInTransaction };
                withEndDateChange = createServiceWith({}, endDateChange);
            });

            const expectEndDateWrite = () => {
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId }, data: expect.objectContaining({ endDate: new Date(endDate) }),
                });
            };

            it("refuses an end-date-only save without a decision when one is required", async () => {
                await expect(withEndDateChange.update(branchId, 1, flagged)).rejects.toMatchObject(required);

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.update).not.toHaveBeenCalled();
                expect(resolveInTransaction).not.toHaveBeenCalled();
            });

            it("answers 409 before the period check when the end precedes the stored start", async () => {
                await expect(withEndDateChange.update(branchId, 1, beforeStoredStart)).rejects.toMatchObject(required);

                expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.client.update).not.toHaveBeenCalled();
                expectNoDateWrites();
            });

            it("answers 409 before the duration check when the repeated duration no longer fits", async () => {
                // Even rechecking against the stored period would fail for this contracted duration.
                client.endDate = lockedClient.endDate = new Date("2026-04-08");
                await expect(withEndDateChange.update(branchId, 1, {
                    ...flagged, endDate: "2026-04-07", duration: 20,
                })).rejects.toMatchObject(required);

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("throws the kept 400 when no decision is required", async () => {
                requiresDecisionInTransaction.mockResolvedValue(false);
                const beforeWrite = jest.fn();

                await expect(withEndDateChange.update(branchId, 1, beforeStoredStart, beforeWrite))
                    .rejects.toMatchObject(invalidPeriod);

                expect(requiresDecisionInTransaction).toHaveBeenCalledTimes(1);
                expect(beforeWrite).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("throws the kept 400 even when the locked row would make the period valid", async () => {
                lockedClient.startDate = new Date("2026-03-30");
                requiresDecisionInTransaction.mockResolvedValue(false);

                await expect(withEndDateChange.update(branchId, 1, beforeStoredStart)).rejects.toMatchObject(invalidPeriod);

                expect(requiresDecisionInTransaction).toHaveBeenCalledWith(prismaService, expect.objectContaining({
                    currentClient: lockedClient,
                }));
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("keeps the pre-lock 400 without the flag", async () => {
                await expect(withEndDateChange.update(branchId, 1, { endDate: beforeStoredStart.endDate }))
                    .rejects.toMatchObject(invalidPeriod);

                expect(prismaService.$transaction).not.toHaveBeenCalled();
            });

            it("keeps the pre-lock 400 with a changed duration", async () => {
                await expect(withEndDateChange.update(branchId, 1, { ...beforeStoredStart, duration: 19 }))
                    .rejects.toMatchObject(invalidPeriod);

                expect(prismaService.$transaction).not.toHaveBeenCalled();
            });

            it("a candidate whose checks pass stores what it stores today", async () => {
                client.duration = lockedClient.duration = null;
                requiresDecisionInTransaction.mockResolvedValue(false);

                await withEndDateChange.update(branchId, 1, { endDate });
                await withEndDateChange.update(branchId, 1, flagged);

                expect(requiresDecisionInTransaction).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(2);
                const [unflaggedWrite, flaggedWrite] = prismaService.client.updateMany.mock.calls;
                expect(unflaggedWrite?.[0].data.duration).toEqual(expect.any(Number));
                expect(flaggedWrite).toStrictEqual(unflaggedWrite);
            });

            it("saves as before when the change needs no decision", async () => {
                requiresDecisionInTransaction.mockResolvedValue(false);

                await withEndDateChange.update(branchId, 1, flagged);

                expect(requiresDecisionInTransaction).toHaveBeenCalledTimes(1);
                expect(resolveInTransaction).not.toHaveBeenCalled();
                expectEndDateWrite();
            });

            it("does not ask when the flag is absent", async () => {
                await withEndDateChange.update(branchId, 1, { endDate });

                expect(requiresDecisionInTransaction).not.toHaveBeenCalled();
                expectEndDateWrite();
            });

            it("does not ask when a decision is sent", async () => {
                const decision = { kind: "EXTEND", decisionKey: "a".repeat(64) } as const;
                await withEndDateChange.update(branchId, 1, { ...flagged, endDateChange: decision });

                expect(requiresDecisionInTransaction).not.toHaveBeenCalled();
                expect(resolveInTransaction).toHaveBeenCalledWith(prismaService, expect.objectContaining({ decision }));
                expectEndDateWrite();
            });

            it("passes the locked client and the requested fields", async () => {
                const startDate = "2026-04-06";
                const fields = {
                    duration: 20, allowSaturdayService: true, allowSundayService: false,
                    allowHolidayService: true, startDateChangeMode: "MOVE",
                } as const;
                await expect(withEndDateChange.update(branchId, 1, {
                    ...flagged, ...fields, startDate, providers: [], allowBusinessDayMismatch: true,
                })).rejects.toMatchObject(required);

                expect(requiresDecisionInTransaction).toHaveBeenCalledTimes(1);
                const [tx, request] = requiresDecisionInTransaction.mock.calls[0]!;
                expect(tx).toBe(prismaService);
                expect(request.currentClient).toBe(lockedClient);
                expect(request.calendar).toBe(KR_BUILTIN_CALENDAR);
                expect(request).toEqual({
                    branchId, clientId: 1, currentClient: lockedClient, calendar: KR_BUILTIN_CALENDAR,
                    requested: { ...fields, startDate: new Date(startDate), endDate: new Date(endDate), hasAllocationInput: true },
                });
            });

            it("fails closed when the end-date service is not wired", async () => {
                await expect(service.update(branchId, 1, flagged))
                    .rejects.toMatchObject({ status: 500, response: { code: "INTERNAL_ERROR" } });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("returns early for a request that carries only the flag", async () => {
                await withEndDateChange.update(branchId, 1, { requireEndDateDecision: true });

                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(prismaService.$queryRaw).not.toHaveBeenCalled();
                expect(requiresDecisionInTransaction).not.toHaveBeenCalled();
            });

            it("asks under the write lock", async () => {
                await expect(withEndDateChange.update(branchId, 1, flagged)).rejects.toMatchObject(required);

                const lockCalls = prismaService.$queryRaw.mock.invocationCallOrder;
                const lockedRead = prismaService.client.findUnique.mock.invocationCallOrder[0]!;
                const classify = requiresDecisionInTransaction.mock.invocationCallOrder[0]!;
                expect(lockCalls.length).toBeGreaterThan(0);
                expect(lockCalls[lockCalls.length - 1]).toBeLessThan(lockedRead);
                expect(lockedRead).toBeLessThan(classify);
            });
        });

        describe("confirmed end-date decisions", () => {
            const storedStart = new Date("2026-04-03");
            const storedEnd = new Date("2026-04-30");
            const slideStart = new Date("2026-04-01");
            const shortEnd = "2026-04-28";
            const longEnd = "2026-05-06";
            const caseId = "case-1";
            const slide = { kind: "SLIDE", decisionKey: "a".repeat(64) } as const;
            const extend = { ...slide, kind: "EXTEND" } as const;
            const sessionCounts = new Map([[caseId, 20]]);
            const startDateChangeDecision = {
                mode: "CONFIRM_STARTED", previousStartDate: storedStart, recordedSessionCount: 0,
                cases: [{ caseId, previousStartDate: storedStart, recordedSessionCount: 0 }],
            };
            const slideResult = {
                kind: "SLIDE", startDate: slideStart, startDateChangeDecision, sessionCounts,
            };
            const extendResult = {
                kind: "EXTEND", startDate: null, startDateChangeDecision: null, sessionCounts,
            };
            const stale = () => new ConflictException(codeOnlyProblemBody("CLIENT_END_DATE_CHANGE_STALE"));
            let resolveInTransaction: jest.Mock;
            let applyInTransaction: jest.Mock;
            let client: ClientEntity;
            let withEndDateChange: ClientService;

            beforeEach(() => {
                client = createClientEntity();
                client.startDate = storedStart;
                client.endDate = storedEnd;
                client.duration = 20;
                client.phone = null;
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.client.findUnique.mockResolvedValue({ ...client, branchId, fetalConfirmation: null });
                resolveInTransaction = jest.fn().mockResolvedValue(slideResult);
                applyInTransaction = jest.fn().mockResolvedValue({ restoreRequiredSessionCount: null });
                withEndDateChange = createServiceWith({ startDateChange: { applyInTransaction } }, { resolveInTransaction });
            });

            describe("finalized end-date decisions", () => {
                function finalizedSave() {
                    const facts: ClientEndDateChangeFacts = {
                        client: {
                            startDate: "2026-04-03", endDate: "2026-04-30", duration: 20, fetalConfirmation: null,
                            allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
                            fullPrice: null, grant: null, actualPrice: null,
                            originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                        },
                        liveSchedule: null,
                        cases: [{
                            caseId, status: "DOCUMENTS_CREATED", version: 7, babyId: null, documentsBlockTrim: true,
                            submittedDates: ["2026-04-30"], sessionDates: ["2026-04-30"],
                        }],
                        babies: [],
                        hasArchivedSubmission: false,
                    };
                    const loadSource = jest.fn().mockResolvedValue(null);
                    const repository = {
                        loadClientEndDateChangeFacts: jest.fn(async () => facts),
                        loadSource,
                        loadSourceInTransaction: loadSource,
                    } as unknown as IServiceRecordEditRepository;
                    const classifier = new ClientEndDateChangeService(holidayCalendar, repository);
                    const endDateChange = new ServiceRecordEndDateChangeService(classifier, repository);
                    const save = createServiceWith({ startDateChange: { applyInTransaction } }, endDateChange);
                    const lifecycle = new ServiceRecordLifecycleService(prismaService as unknown as PrismaService, holidayCalendar);
                    serviceRecordLifecycleService.validatePeriodChange.mockImplementation(lifecycle.validatePeriodChange.bind(lifecycle));
                    serviceRecordLifecycleService.syncFinalizedPeriods.mockImplementation(lifecycle.syncFinalizedPeriods.bind(lifecycle));

                    const storedClient = { ...client, branchId, fetalConfirmation: null };
                    prismaService.client.updateMany.mockImplementation(async ({ data }) => {
                        if (data.endDate !== undefined) storedClient.endDate = data.endDate;
                        return { count: 1 };
                    });
                    Object.assign(prismaService.client, { findFirst: jest.fn(async () => storedClient) });
                    Object.assign(prismaService, { service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } });
                    const record = {
                        id: caseId, status: "DOCUMENTS_CREATED", startDate: storedStart, endDate: storedEnd,
                        requiredSessionCount: 20, assignments: [],
                        days: [{ serviceDate: storedEnd, locked: true, caseSessionIndex: 20, sessionIndex: 20 }],
                    };
                    prismaService.service_record_case.findMany.mockResolvedValue([record]);
                    prismaService.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
                        query.sql.includes('FROM "service_record_case"') ? [{ id: record.id }] : [{ id: 1 }]);
                    const classify = (endDate: string) => classifier.classify(null, loadSource, { branchId, clientId: 1, endDate });
                    return { facts, classify, save };
                }

                it("allows an admin end-date extension on a finalized client and moves the finalized case end", async () => {
                    const { classify, save } = finalizedSave();
                    const { classification } = await classify(longEnd);
                    expect(classification).toMatchObject({ kind: "EXTEND", decisionKey: expect.any(String) });

                    await save.update(branchId, 1, {
                        endDate: longEnd, endDateChange: { kind: "EXTEND", decisionKey: classification.decisionKey! },
                    });

                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { branchId, id: 1 }, data: expect.objectContaining({ startDate: undefined, endDate: new Date(longEnd) }),
                    });
                    expect(prismaService.service_record_case.update).toHaveBeenCalledTimes(1);
                    expect(prismaService.service_record_case.update).toHaveBeenCalledWith({
                        where: { id: caseId, branchId },
                        data: {
                            startDate: storedStart, endDate: new Date(longEnd), finalizationDueAt: expect.any(Date),
                            version: { increment: 1 },
                        },
                    });
                    expect(prismaService.service_record_day.updateMany).not.toHaveBeenCalled();
                    expect(applyInTransaction).not.toHaveBeenCalled();
                });

                it("refuses an end date before a finalized session with SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION and writes nothing", async () => {
                    const { save } = finalizedSave();

                    await expect(save.update(branchId, 1, { endDate: shortEnd, requireEndDateDecision: true }))
                        .rejects.toMatchObject({ response: { code: "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" } });

                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expect(serviceRecordLifecycleService.syncFinalizedPeriods).not.toHaveBeenCalled();
                    expectNoDateWrites();
                });

                it.each([
                    { version: 8 }, { status: "COMPLETED" }, { caseId: "replacement-case" },
                ])("makes the save stale when a finalized case changes after the preview (%j)", async (change) => {
                    const { facts, classify, save } = finalizedSave();
                    const { classification } = await classify(longEnd);
                    expect(classification).toMatchObject({ kind: "EXTEND", decisionKey: expect.any(String) });
                    Object.assign(facts.cases[0]!, change);

                    await expect(save.update(branchId, 1, {
                        endDate: longEnd, endDateChange: { kind: "EXTEND", decisionKey: classification.decisionKey! },
                    })).rejects.toMatchObject({ response: { code: "CLIENT_END_DATE_CHANGE_STALE" } });

                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                    expectNoDateWrites();
                });
            });

            it("writes a slide through the start-date change service", async () => {
                await withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: slide });

                expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
                expect(applyInTransaction).toHaveBeenCalledWith(prismaService, expect.objectContaining({
                    branchId, clientId: 1, newStartDate: slideStart, decision: startDateChangeDecision, datePolicy: "consecutive",
                }));
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: expect.objectContaining({ startDate: slideStart, endDate: new Date(shortEnd) }),
                });
                expect(prismaService.client.updateMany.mock.calls[0]?.[0].data.duration).toBeUndefined();
                expect(prismaService.$queryRaw.mock.invocationCallOrder[0])
                    .toBeLessThan(resolveInTransaction.mock.invocationCallOrder[0]!);
                expect(resolveInTransaction.mock.invocationCallOrder[0])
                    .toBeLessThan(prismaService.client.updateMany.mock.invocationCallOrder[0]!);
                expect(prismaService.client.updateMany.mock.invocationCallOrder[0])
                    .toBeLessThan(applyInTransaction.mock.invocationCallOrder[0]!);
            });

            it("a SLIDE hands the overlap validator to the start-date writer", async () => {
                const scheduleId = 7;
                const liveSchedules = [
                    { id: scheduleId, startDate: storedStart, endDate: storedEnd },
                    { id: 8, startDate: new Date("2026-03-01"), endDate: new Date("2026-04-01") },
                ];
                prismaService.employee_schedule.findMany.mockResolvedValue(liveSchedules);
                await withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: slide });

                const [, writerParams] = applyInTransaction.mock.calls[0]! as Parameters<
                    ServiceRecordStartDateChangeService["applyInTransaction"]
                >;
                const validate = writerParams.validateCorrectedPeriods!;
                expect(validate).toEqual(expect.any(Function));
                await expect(validate([{ scheduleId, startDate: slideStart, endDate: new Date(shortEnd) }]))
                    .rejects.toMatchObject({ status: 409, response: { code: "EMPLOYEE_SCHEDULE_OVERLAP" } });
                await expect(validate([{ scheduleId, startDate: storedStart, endDate: new Date(shortEnd) }]))
                    .resolves.toBeUndefined();
                expect(prismaService.employee_schedule.findMany).toHaveBeenCalledWith(expect.objectContaining({
                    where: expect.objectContaining({ branchId, clientId: 1, replaced: false, terminatedAt: null }),
                }));
            });

            it("an ordinary start-date move passes no validator", async () => {
                serviceRecordLifecycleService.validatePeriodChange.mockResolvedValue({
                    ...startDateChangeDecision, mode: "MOVE",
                });

                await withEndDateChange.update(branchId, 1, {
                    startDate: "2026-04-01", startDateChangeMode: "MOVE",
                });

                expect(applyInTransaction).toHaveBeenCalledTimes(1);
                expect(applyInTransaction.mock.calls[0]![1]).not.toHaveProperty("validateCorrectedPeriods");
                expect(resolveInTransaction).not.toHaveBeenCalled();
            });

            it("defers the cut when a start-date move restores a legacy count lowered by sync", async () => {
                const record = { id: caseId, requiredSessionCount: 20 };
                prismaService.service_record_case.findMany.mockImplementation(async ({ select }) =>
                    select?.requiredSessionCount ? [{ ...record }] : []);
                serviceRecordLifecycleService.validatePeriodChange.mockResolvedValue({
                    ...startDateChangeDecision, mode: "MOVE",
                });
                applyInTransaction.mockResolvedValue({ restoreRequiredSessionCount: 20 });
                serviceRecordLifecycleService.ensureAllForClient.mockImplementation(async () => {
                    record.requiredSessionCount = 18;
                    return [{ ...record }];
                });
                prismaService.service_record_case.update.mockImplementation(async ({ data }) => Object.assign(record, data));

                await withEndDateChange.update(branchId, 1, { startDate: "2026-04-01", startDateChangeMode: "MOVE" });

                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                    1, prismaService, expect.anything(), undefined, expect.any(Function), { deferSessionCut: true },
                );
                expect(prismaService.service_record_case.update).toHaveBeenCalledWith({
                    where: { id: caseId, branchId }, data: { requiredSessionCount: 20 },
                });
                expect(record.requiredSessionCount).toBe(20);
                expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany.mock.calls[0]![0].data).not.toHaveProperty("originalDuration");
            });

            it("accepts a slid end before the stored start", async () => {
                const startDate = new Date("2026-03-06");
                const endDate = "2026-04-02";
                resolveInTransaction.mockResolvedValue({ ...slideResult, startDate });

                await withEndDateChange.update(branchId, 1, { endDate, endDateChange: slide });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ startDate, endDate: new Date(endDate) }),
                }));
            });

            it("does not ask to confirm the service period for a decided save", async () => {
                resolveInTransaction.mockResolvedValue({ ...slideResult, startDate: storedStart });

                await withEndDateChange.update(branchId, 1, { endDate: shortEnd, duration: 20, endDateChange: slide });

                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ endDate: new Date(shortEnd) }),
                }));
            });

            it("keeps the session count on an extend", async () => {
                resolveInTransaction.mockResolvedValue(extendResult);
                serviceRecordLifecycleService.ensureAllForClient.mockResolvedValue([{ id: caseId, requiredSessionCount: 18 }]);

                await withEndDateChange.update(branchId, 1, { endDate: longEnd, endDateChange: extend });

                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith({
                    branchId, clientId: 1, startDate: undefined, endDate: new Date(longEnd),
                    duration: undefined, startDateChangeMode: undefined,
                }, prismaService);
                expect(prismaService.service_record_case.update).toHaveBeenCalledWith({
                    where: { id: caseId, branchId }, data: { requiredSessionCount: 20 },
                });
                expect(applyInTransaction).not.toHaveBeenCalled();
            });

            it.each([
                ["aligns the live schedule on an extend of a confirmed client", "CONFIRMED"],
                ["does not align a live schedule on an extend of an unconfirmed client", "UNCONFIRMED"],
            ])("%s", async (_label, fetalConfirmation) => {
                resolveInTransaction.mockResolvedValue(extendResult);
                const liveSchedule = {
                    id: 7, primaryEmployeeId: 30, secondaryEmployeeId: null,
                    startDate: storedStart, endDate: storedEnd, recordTeamSlots: [], recordBabyAssignments: [],
                };
                Object.assign(prismaService, { client_baby: {} });
                prismaService.client.findUnique.mockResolvedValue({ ...client, branchId, fetalConfirmation });
                prismaService.client.findMany.mockResolvedValue([{
                    id: 1, fetalConfirmation, babies: [], employeeSchedules: [liveSchedule],
                }]);
                prismaService.employee_schedule.findFirst.mockResolvedValueOnce(liveSchedule);

                await withEndDateChange.update(branchId, 1, { endDate: longEnd, endDateChange: extend });

                if (fetalConfirmation === "CONFIRMED") {
                    expect(prismaService.employee_schedule.updateMany).toHaveBeenCalledWith({
                        where: { branchId, clientId: 1, id: liveSchedule.id },
                        data: { startDate: storedStart, endDate: new Date(longEnd) },
                    });
                } else {
                    expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                }
            });

            describe("live schedule alignment", () => {
                const trim = { ...slide, kind: "TRIM" } as const;
                const trimResult = { ...extendResult, kind: "TRIM", classification: { trim: [] } };
                const repeatedStart = "2026-04-03";
                const trimEnd = "2026-04-08";
                const extendEnd = "2026-04-10";
                const liveSchedule = {
                    id: 7, primaryEmployeeId: 30, secondaryEmployeeId: null,
                    startDate: new Date("2026-04-08"), endDate: new Date("2026-04-09"),
                    recordTeamSlots: [], recordBabyAssignments: [],
                };

                const arrangeConfirmedClient = (bookingConfirmedAt: Date | null = new Date("2026-04-02"), voucherClient = true) => {
                    Object.assign(client, { bookingConfirmedAt, endDate: liveSchedule.endDate, duration: 5, voucherClient });
                    const snapshot = { ...client, branchId, fetalConfirmation: "CONFIRMED", fetalType: null };
                    Object.assign(prismaService, { client_baby: {} });
                    prismaService.client.findUnique.mockResolvedValue(snapshot);
                    prismaService.client.findMany.mockResolvedValue([{
                        ...snapshot, babies: [], employeeSchedules: [liveSchedule],
                    }]);
                    prismaService.employee_schedule.findFirst.mockResolvedValueOnce(liveSchedule);
                };

                const expectScheduleAlignment = (startDate: Date, endDate: Date) => {
                    expect(prismaService.employee_schedule.updateMany).toHaveBeenCalledWith({
                        where: { branchId, clientId: 1, id: liveSchedule.id }, data: { startDate, endDate },
                    });
                };

                const expectEndDateOnlyWrite = (endDate: string) => {
                    expectScheduleAlignment(liveSchedule.startDate, new Date(endDate));
                    expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledWith({
                        branchId, clientId: 1, startDate: undefined, endDate: new Date(endDate),
                        duration: undefined, startDateChangeMode: undefined,
                    }, prismaService);
                    expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                        where: { id: 1, branchId },
                        data: expect.objectContaining({ startDate: undefined, endDate: new Date(endDate) }),
                    });
                };

                beforeEach(() => {
                    withEndDateChange = createServiceWith({ startDateChange: { applyInTransaction } }, {
                        resolveInTransaction, applyTrimInTransaction: jest.fn().mockResolvedValue(undefined),
                    });
                });

                it.each([
                    ["trim", trim, trimResult, trimEnd],
                    ["extend", extend, extendResult, extendEnd],
                ] as const)("keeps the live schedule's start when a decided %s repeats the unchanged client start", async (_label, decision, result, endDate) => {
                    arrangeConfirmedClient();
                    resolveInTransaction.mockResolvedValue(result);

                    await withEndDateChange.update(branchId, 1, { startDate: repeatedStart, endDate, endDateChange: decision });

                    expectEndDateOnlyWrite(endDate);
                });

                it("keeps the live schedule's start for a client whose booking is not confirmed yet", async () => {
                    arrangeConfirmedClient(null);
                    resolveInTransaction.mockResolvedValue(trimResult);

                    await withEndDateChange.update(branchId, 1, { endDate: trimEnd, endDateChange: trim });

                    expectEndDateOnlyWrite(trimEnd);
                });

                it("still moves the schedule start for an ordinary save that changes the start", async () => {
                    arrangeConfirmedClient();
                    const startDate = "2026-04-06";

                    await withEndDateChange.update(branchId, 1, { startDate });

                    expectScheduleAlignment(new Date(startDate), liveSchedule.endDate);
                    expect(resolveInTransaction).not.toHaveBeenCalled();
                });

                it("passes a decided slide to the start-date writer without aligning the live schedule directly", async () => {
                    arrangeConfirmedClient();

                    await withEndDateChange.update(branchId, 1, { endDate: trimEnd, endDateChange: slide });

                    expect(applyInTransaction).toHaveBeenCalledWith(prismaService, expect.objectContaining({
                        branchId, clientId: 1, newStartDate: slideStart, decision: startDateChangeDecision,
                    }));
                    expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                });

                it("refuses a decided trim that would also replace the caregiver schedule of a confirmed client", async () => {
                    arrangeConfirmedClient();
                    resolveInTransaction.mockResolvedValue(trimResult);
                    prismaService.employee_schedule.create.mockResolvedValue({ id: 8 });

                    await expect(withEndDateChange.update(branchId, 1, {
                        endDate: trimEnd, endDateChange: trim, primaryEmployeeId: 31,
                    })).rejects.toMatchObject({
                        status: 409,
                        response: clientProblemResponse("REQUEST_CONFLICT", "/endDateChange", "INVALID_VALUE",
                            "종료일 변경과 제공인력 변경은 따로 저장해 주세요."),
                    });

                    expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });

                it("hands over as an ordinary save when a decided trim changes the caregiver of a client that is not confirmed", async () => {
                    jest.useFakeTimers().setSystemTime(new Date("2026-04-08T01:00:00Z"));
                    try {
                        Object.assign(client, { bookingConfirmedAt: new Date("2026-04-02"), endDate: liveSchedule.endDate, duration: 5, voucherClient: true });
                        prismaService.client.findUnique.mockResolvedValue({ ...client, branchId, fetalConfirmation: "UNCONFIRMED" });
                        prismaService.employee_schedule.findFirst.mockResolvedValueOnce(liveSchedule);
                        prismaService.employee_schedule.create.mockResolvedValue({ id: 8 });
                        resolveInTransaction.mockResolvedValue(trimResult);

                        await withEndDateChange.update(branchId, 1, {
                            endDate: trimEnd, endDateChange: trim, primaryEmployeeId: 31,
                        });

                        expect(prismaService.employee_schedule.update).toHaveBeenCalledWith({
                            where: { id: liveSchedule.id }, data: { replaced: true, endDate: liveSchedule.startDate },
                        });
                        expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                            data: expect.objectContaining({
                                branchId, clientId: 1, primaryEmployeeId: 31, replaced: false,
                                startDate: liveSchedule.startDate, endDate: new Date(trimEnd),
                            }),
                        });
                        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                            where: { id: 1, branchId }, data: expect.objectContaining({ endDate: new Date(trimEnd) }),
                        });
                    } finally {
                        jest.useRealTimers();
                    }
                });

                it("points at the end-date decision when a decided trim changes only the secondary caregiver", async () => {
                    arrangeConfirmedClient();
                    resolveInTransaction.mockResolvedValue(trimResult);
                    prismaService.employee_schedule.create.mockResolvedValue({ id: 8 });

                    await expect(withEndDateChange.update(branchId, 1, {
                        endDate: trimEnd, endDateChange: trim, secondaryEmployeeId: 31,
                    })).rejects.toMatchObject({
                        status: 409,
                        response: clientProblemResponse("REQUEST_CONFLICT", "/endDateChange", "INVALID_VALUE",
                            "종료일 변경과 제공인력 변경은 따로 저장해 주세요."),
                    });

                    expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                    expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });

                it("keeps the self-pay caregiver refusal on its caregiver pointer for a decided end-date change", async () => {
                    arrangeConfirmedClient(undefined, false);
                    resolveInTransaction.mockResolvedValue(trimResult);

                    await expect(withEndDateChange.update(branchId, 1, {
                        endDate: trimEnd, endDateChange: trim, primaryEmployeeId: 31,
                    })).rejects.toMatchObject({
                        status: 409,
                        response: clientProblemResponse("REQUEST_CONFLICT", "/primaryEmployeeId", "INVALID_VALUE",
                            "현재 아기 및 담당자 배정을 확인해 주세요."),
                    });

                    expect(resolveInTransaction).toHaveBeenCalled();
                    expectNoDateWrites();
                    expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                    expect(prismaService.client.update).not.toHaveBeenCalled();
                    expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                });

                it("reads the live schedule with the shared rule", async () => {
                    arrangeConfirmedClient();
                    resolveInTransaction.mockResolvedValue(extendResult);

                    await withEndDateChange.update(branchId, 1, { endDate: extendEnd, endDateChange: extend });

                    expect(prismaService.employee_schedule.findFirst).toHaveBeenNthCalledWith(1, {
                        where: clientLiveScheduleWhere({ branchId, clientId: 1 }), orderBy: CLIENT_LIVE_SCHEDULE_ORDER,
                    });
                });
            });

            it("passes the allocation flag to the resolver", async () => {
                resolveInTransaction.mockRejectedValue(stale());
                await expect(withEndDateChange.update(branchId, 1, {
                    endDate: shortEnd, endDateChange: slide, providers: [{ slot: 0, employeeId: 30 }],
                })).rejects.toMatchObject({ status: 409, response: { code: "CLIENT_END_DATE_CHANGE_STALE" } });

                expect(resolveInTransaction).toHaveBeenCalledWith(prismaService, expect.objectContaining({
                    requested: expect.objectContaining({ hasAllocationInput: true }),
                }));
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                expect(applyInTransaction).not.toHaveBeenCalled();
            });

            it("writes nothing when the decision is stale", async () => {
                resolveInTransaction.mockRejectedValue(stale());
                await expect(withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: slide }))
                    .rejects.toMatchObject({ status: 409, response: { code: "CLIENT_END_DATE_CHANGE_STALE" } });

                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(applyInTransaction).not.toHaveBeenCalled();
            });

            it("refuses a decision when the end-date service is not wired", async () => {
                await expect(service.update(branchId, 1, { endDate: shortEnd, endDateChange: slide }))
                    .rejects.toBeInstanceOf(InternalServerErrorException);
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            });

            it("returns early for a request that carries only the decision", async () => {
                const controller = new ClientController(withEndDateChange);
                await controller.update({ branchId, userId: "user" }, 1, { endDateChange: slide });

                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(prismaService.$queryRaw).not.toHaveBeenCalled();
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(resolveInTransaction).not.toHaveBeenCalled();
            });

            it("leaves a save without a decision untouched", async () => {
                await withEndDateChange.update(branchId, 1, { endDate: longEnd });

                expect(resolveInTransaction).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.validatePeriodChange).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ endDate: new Date(longEnd), startDate: undefined }),
                }));
            });

            it("accepts a decided extend when the stored duration exceeds the stored period's service days", async () => {
                // The stored period has 18 weekdays, but the extended period fits the saved 20.
                client.endDate = new Date(shortEnd);
                prismaService.client.findUnique.mockResolvedValue({ ...client, branchId, fetalConfirmation: null });
                resolveInTransaction.mockResolvedValue(extendResult);

                await withEndDateChange.update(branchId, 1, {
                    endDate: longEnd, duration: client.duration, endDateChange: extend,
                });

                expect(resolveInTransaction).toHaveBeenCalledTimes(1);
                expect(prismaService.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ endDate: new Date(longEnd) }),
                }));
            });

            describe("trim", () => {
                const trim = { ...slide, kind: "TRIM" } as const;
                const trimCases = [{ caseId, before: 20, after: 18, removedSessionIndexes: [19, 20] }];
                const trimResult = {
                    kind: "TRIM", startDate: null, startDateChangeDecision: null,
                    sessionCounts: new Map([[caseId, 18]]), classification: { trim: trimCases },
                };
                let tx: ReturnType<typeof createMockPrismaService>;
                let applyTrimInTransaction: jest.Mock;
                let commitTransaction: jest.Mock;

                beforeEach(() => {
                    tx = createMockPrismaService();
                    tx.client.findUnique.mockResolvedValue({ ...client, branchId, fetalConfirmation: null });
                    commitTransaction = jest.fn();
                    prismaService.$transaction.mockImplementation(async (callback) => {
                        const result = await callback(tx);
                        commitTransaction();
                        return result;
                    });
                    applyTrimInTransaction = jest.fn().mockResolvedValue(undefined);
                    resolveInTransaction.mockResolvedValue(trimResult);
                    withEndDateChange = createServiceWith({ startDateChange: { applyInTransaction } }, {
                        resolveInTransaction, applyTrimInTransaction,
                    });
                });

                function storedCutClient(fields: Partial<ClientEntity> = {}, fetalConfirmation: "CONFIRMED" | null = null) {
                    // Keep the preflight and locked reads distinct, as they are in production.
                    client = Object.assign(client, cutNonVoucher, fields);
                    const row = { ...client, branchId, fetalConfirmation, employeeSchedules: [] };
                    tx.client.findUnique.mockImplementation(async () => ({ ...row }));
                    tx.$queryRaw.mockImplementation(async (query: Prisma.Sql) =>
                        query.sql.includes('FROM "service_record_case"') ? [{ id: query.values[0] }] : [{ id: 1 }]);
                    Object.assign(tx.client, { findFirst: jest.fn(async () => ({ ...row })) });
                    tx.client.updateMany.mockImplementation(async ({ data }) => {
                        for (const [field, value] of Object.entries(data)) {
                            if (value !== undefined) Object.assign(row, { [field]: value });
                        }
                        return { count: 1 };
                    });
                    return row;
                }

                function storedTrimCase(before: number, after: number) {
                    const record = { id: caseId, requiredSessionCount: before };
                    tx.service_record_case.findMany.mockResolvedValue([record]);
                    applyTrimInTransaction.mockImplementation(async () => { record.requiredSessionCount = after; });
                    resolveInTransaction.mockResolvedValue({
                        ...trimResult,
                        sessionCounts: new Map([[caseId, after]]),
                        classification: { trim: [{ caseId, before, after, removedSessionIndexes: [after + 1, before] }] },
                    });
                    return record;
                }

                async function expectLockedFields(result: Promise<unknown>) {
                    await expect(result).rejects.toBeInstanceOf(ConflictException);
                    await expect(result).rejects.toMatchObject({
                        status: 409, response: { code: "CLIENT_SESSION_CUT_FIELDS_LOCKED" },
                    });
                    expect(tx.client.updateMany).not.toHaveBeenCalled();
                    expect(tx.service_record_case.update).not.toHaveBeenCalled();
                    expect(applyTrimInTransaction).not.toHaveBeenCalled();
                }

                it("refuses a changed cut client total from the locked reread before any write", async () => {
                    storedCutClient();
                    findClientByIdUsecase.execute.mockResolvedValue({ ...client, ...neverCut });
                    await expectLockedFields(withEndDateChange.update(branchId, 1, { fullPrice: "950000" }));
                });

                it("accepts the same normalized cut client prices and writes an unlocked change", async () => {
                    const row = storedCutClient();
                    await withEndDateChange.update(branchId, 1, {
                        type: "A통합1형", fullPrice: "900,000", address: "Updated address",
                    });
                    expect(row).toMatchObject({ ...cutNonVoucher, address: "Updated address" });
                    expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
                });

                it.each([
                    [cutVoucher, { type: "A통합2형" }],
                    [cutVoucher, { voucherClient: false }],
                    [cutNonVoucher, { duration: 17 }],
                ])("refuses a changed locked field %j %j", async (fields, patch) => {
                    storedCutClient(fields);
                    await expectLockedFields(withEndDateChange.update(branchId, 1, patch));
                });

                it.each([{ duration: 18 }, { grant: "0" }, { grant: "100000" }])(
                    "accepts %j without treating a legacy null grant as a price change",
                    async (patch) => {
                        const row = storedCutClient({ grant: null });
                        await withEndDateChange.update(branchId, 1, { ...patch, address: "Updated address" });
                        expect(row).toMatchObject({ ...cutNonVoucher, address: "Updated address" });
                    },
                );

                it("refuses a total change even when the stored grant is legacy null", async () => {
                    storedCutClient({ grant: null });
                    await expectLockedFields(withEndDateChange.update(branchId, 1, { fullPrice: "950000" }));
                });

                it("refuses a price change in the same save as a decided TRIM for a never-cut client", async () => {
                    storedCutClient({ ...neverCut, duration: 20, fullPrice: "1000000", actualPrice: "1000000" });
                    const record = storedTrimCase(20, 18);
                    await expectLockedFields(withEndDateChange.update(branchId, 1, {
                        endDate: shortEnd, endDateChange: trim, fullPrice: "2000000",
                    }));
                    expect(record.requiredSessionCount).toBe(20);
                });

                it("accepts the stored duration in a decided TRIM with a legacy null grant", async () => {
                    const row = storedCutClient({ ...neverCut, duration: 20, fullPrice: "1000000", grant: null, actualPrice: "1000000" });
                    storedTrimCase(20, 18);
                    await withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: trim, duration: 20 });
                    expect(row).toMatchObject({ duration: 18, fullPrice: "900000", actualPrice: "900000" });
                });

                it.each([
                    [cutNonVoucher, { fullPrice: "950000" }, { fullPrice: "950000", actualPrice: "950000" }],
                    [cutNonVoucher, { fullPrice: "900,000", type: "A통합1형" }, { fullPrice: "900000", type: null }],
                    [cutVoucher, { type: "A통합2형" }, { type: "A통합2형" }],
                    [cutVoucher, { voucherClient: false }, { voucherClient: false, type: null, grant: "0", actualPrice: "2049600" }],
                    [cutNonVoucher, { duration: 17 }, { duration: 17 }],
                ])("keeps ordinary updates available before any cut (%j %j)", async (fields, patch, expected) => {
                    const row = storedCutClient({ ...fields, ...neverCut });
                    await withEndDateChange.update(branchId, 1, patch);
                    expect(row).toMatchObject({ ...neverCut, ...expected });
                    expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
                });

                it("cuts stored values again when unchanged values accompany a second TRIM", async () => {
                    const row = storedCutClient({ endDate: new Date(shortEnd) });
                    storedTrimCase(18, 16);
                    await withEndDateChange.update(branchId, 1, {
                        endDate: "2026-04-24", endDateChange: trim, duration: 18,
                        type: null, voucherClient: false, fullPrice: "900000", grant: "0", actualPrice: "900000",
                    });
                    expect(row).toMatchObject({
                        duration: 16, fullPrice: "800000", grant: "0", actualPrice: "800000",
                        originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
                    });
                });

                it.each([true, false])("stores exactly the previewed cut with a second baby (active %s)", async (secondActive) => {
                    const row = storedCutClient({
                        ...neverCut, duration: 20, fullPrice: "1000000", actualPrice: "1000000",
                    }, "CONFIRMED");
                    const babies = [{ id: "baby-1", active: true }, { id: "baby-2", active: secondActive }];
                    const records = babies.map(({ id }, index) => ({
                        id: `case-${index + 1}`, babyId: id, status: "IN_PROGRESS", version: 7,
                        startDate: storedStart, endDate: storedEnd, requiredSessionCount: 20,
                        currentRevisionId: null, currentUsableRevisionId: null, currentUsableDocumentVersion: null,
                        plannedSessions: null as ServiceRecordEditSource["plannedSessions"],
                    }));
                    const startDate = "2026-04-03";
                    const endDate = "2026-04-30";
                    const sources: ServiceRecordEditSource[] = records.map((record) => {
                        const assignmentId = `assignment-${record.id}`;
                        let date = startDate;
                        const plannedSessions = Array.from({ length: 20 }, (_, index) => {
                            const serviceDate = date;
                            date = KR_BUILTIN_CALENDAR.nextBusinessDay(date);
                            return {
                                sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId,
                                scheduleId: 9, employeeId: 5, provenanceVersion: "case-7",
                            };
                        });
                        return {
                            caseId: record.id, caseVersion: 7, formVersion: 1, requiredSessionCount: 20, startDate, endDate,
                            client: {
                                id: 1, branchId, name: row.name, duration: 20, startDate, endDate, serviceStatus: row.serviceStatus,
                            },
                            header: { momName: null, momBirth: null, babyName: null, babyBirth: null, deliveryType: null, babyWeight: null },
                            caseLifecycle: {
                                status: "IN_PROGRESS", completedAt: null, finalizationDueAt: null,
                                finalizationStartedAt: null, finalizedAt: null, documentsCompletedAt: null,
                            },
                            plannedSessions,
                            assignments: [{
                                id: assignmentId, branchId, serviceRecordCaseId: record.id, scheduleId: 9, employeeId: 5,
                                employeeName: "Caregiver", startDate, endDate, replaced: false,
                                scheduleStartDate: startDate, scheduleEndDate: endDate, scheduleTerminatedAt: null,
                                primaryEmployeeId: 5, secondaryEmployeeId: null, primaryEmployeeName: "Caregiver",
                            }],
                            sessions: [],
                        };
                    });
                    const facts: ClientEndDateChangeFacts = {
                        client: { ...row, startDate, endDate },
                        liveSchedule: null, babies, hasArchivedSubmission: true,
                        cases: records.map(({ id, babyId, status, version }) => ({
                            caseId: id, babyId, status, version, documentsBlockTrim: false, submittedDates: [], sessionDates: [],
                        })),
                    };
                    const loadSource = jest.fn(async (_branch: string, target: { caseId: string }) =>
                        sources.find(({ caseId }) => caseId === target.caseId) ?? null);
                    const repository = {
                        loadClientEndDateChangeFacts: jest.fn(async () => facts),
                        loadSource,
                        loadSourceInTransaction: jest.fn(async (_tx, branchId, target) => loadSource(branchId, target)),
                    } as unknown as IServiceRecordEditRepository;
                    const previewService = new ClientEndDateChangeService(holidayCalendar, repository);
                    const save = createServiceWith({}, new ServiceRecordEndDateChangeService(previewService, repository));
                    const lifecycle = new ServiceRecordLifecycleService(prismaService as unknown as PrismaService, holidayCalendar);
                    serviceRecordLifecycleService.ensureAllForClient.mockImplementation(lifecycle.ensureAllForClient.bind(lifecycle));
                    jest.spyOn(lifecycle, "recompute").mockImplementation(async (id) => records.find((record) => record.id === id)! as never);
                    Object.assign(tx, {
                        client_baby: { findMany: jest.fn(async () => babies.filter(({ active }) => active)) },
                        service_record_baby_assignment: { findMany: jest.fn().mockResolvedValue([]) },
                        service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
                    });
                    Object.assign(tx.service_record_case, {
                        findFirst: jest.fn(async ({ where }) => records.find(({ id }) => id === where.id) ?? null),
                        findUnique: jest.fn(async ({ where }) => records.find(({ id }) => id === where.id) ?? null),
                    });
                    tx.service_record_case.findMany.mockResolvedValue(records);
                    tx.service_record_case.update.mockImplementation(async ({ where, data }) =>
                        Object.assign(records.find(({ id }) => id === where.id)!, data));

                    const preview = await previewService.preview(branchId, 1, { endDate: shortEnd });
                    expect(preview).toMatchObject({
                        kind: "TRIM",
                        sessionCut: {
                            duration: { before: 20, after: 18 },
                            fullPrice: { before: "1000000", after: "900000" },
                            grant: { before: "0", after: "0" },
                            actualPrice: { before: "1000000", after: "900000" },
                        },
                    });
                    await save.update(branchId, 1, { endDate: shortEnd, endDateChange: { kind: "TRIM", decisionKey: preview.decisionKey! } });
                    expect(row).toMatchObject({ duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" });
                    expect(records.map(({ requiredSessionCount }) => requiredSessionCount)).toEqual([18, secondActive ? 18 : 20]);
                    if (!secondActive) {
                        expect(tx.service_record_case.update.mock.calls.every(([{ where }]) => where.id !== "case-2")).toBe(true);
                    }
                });

                it("applies a trim after the client row and before the record sync", async () => {
                    const lockedEndDate = "2026-05-01";
                    tx.client.findUnique.mockResolvedValue({ ...client, endDate: new Date(lockedEndDate), branchId, fetalConfirmation: null });
                    jest.mocked(holidayCalendar.forBranch).mockResolvedValue(KR_BUILTIN_CALENDAR);
                    serviceRecordLifecycleService.ensureAllForClient.mockResolvedValue([{ id: caseId, requiredSessionCount: 20 }]);

                    await withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: trim, actorUserId: "actor" });

                    expect(applyTrimInTransaction).toHaveBeenCalledTimes(1);
                    expect(applyTrimInTransaction).toHaveBeenCalledWith(tx, {
                        branchId, clientId: 1, trim: trimCases, actorUserId: "actor", calendar: KR_BUILTIN_CALENDAR,
                        endDate: shortEnd, previousEndDate: lockedEndDate,
                    });
                    expect(tx.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                        data: expect.objectContaining({ endDate: new Date(shortEnd), duration: undefined }),
                    }));
                    expect(tx.client.updateMany.mock.invocationCallOrder[0])
                        .toBeLessThan(applyTrimInTransaction.mock.invocationCallOrder[0]!);
                    expect(applyTrimInTransaction.mock.invocationCallOrder[0])
                        .toBeLessThan(serviceRecordLifecycleService.ensureAllForClient.mock.invocationCallOrder[0]!);
                    expect(tx.service_record_case.update).toHaveBeenCalledWith({
                        where: { id: caseId, branchId }, data: { requiredSessionCount: 18 },
                    });
                    expect(serviceRecordLifecycleService.recompute).toHaveBeenCalledWith(caseId, tx, KR_BUILTIN_CALENDAR, expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
                    expect(applyInTransaction).not.toHaveBeenCalled();
                });

                it("writes the cut in the trim transaction after count updates and before the contract comparison", async () => {
                    const storedClient = { ...client, branchId, fullPrice: "1000000", grant: "0", actualPrice: "1000000" };
                    tx.client.findUnique.mockImplementation(async () => ({ ...storedClient }));
                    const findFirst = jest.fn(async () => ({ ...storedClient }));
                    Object.assign(tx.client, { findFirst });
                    tx.client.updateMany.mockImplementation(async ({ data }) => {
                        for (const [field, value] of Object.entries(data)) {
                            if (value !== undefined) Object.assign(storedClient, { [field]: value });
                        }
                        return { count: 1 };
                    });
                    const record = { id: caseId, requiredSessionCount: 20 };
                    tx.service_record_case.findMany.mockImplementation(async ({ select }) =>
                        select?.requiredSessionCount ? [{ ...record }] : []);
                    applyTrimInTransaction.mockImplementation(async () => { record.requiredSessionCount = 18; });
                    serviceRecordLifecycleService.ensureAllForClient.mockImplementation(async () => {
                        record.requiredSessionCount = 19;
                        return [{ ...record }];
                    });
                    tx.service_record_case.update.mockImplementation(async ({ data }) => Object.assign(record, data));
                    const recordContractInfoChangeInTransaction = jest.fn();
                    const clientNoteService = { recordContractInfoChangeInTransaction } as unknown as ClientNoteService;
                    withEndDateChange = createServiceWith({ clientNoteService }, { resolveInTransaction, applyTrimInTransaction });

                    await withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: trim });

                    const cut = {
                        duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000",
                        originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
                    };
                    expect(tx.client.updateMany).toHaveBeenCalledTimes(2);
                    expect(tx.client.updateMany).toHaveBeenLastCalledWith({ where: { id: 1, branchId }, data: cut });
                    const [capture] = tx.service_record_case.findMany.mock.calls.flatMap(([args], index) =>
                        args.select?.requiredSessionCount ? [tx.service_record_case.findMany.mock.invocationCallOrder[index]] : []);
                    const cutOrder = tx.client.updateMany.mock.invocationCallOrder[1]!;
                    expect(capture).toBeLessThan(applyTrimInTransaction.mock.invocationCallOrder[0]!);
                    expect(serviceRecordLifecycleService.recompute.mock.invocationCallOrder[0]).toBeLessThan(cutOrder);
                    expect(cutOrder).toBeLessThan(recordContractInfoChangeInTransaction.mock.invocationCallOrder[0]!);
                    expect(recordContractInfoChangeInTransaction).toHaveBeenCalledTimes(1);
                    expect(recordContractInfoChangeInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
                        before: expect.objectContaining({ duration: 20, fullPrice: "1000000", grant: "0", actualPrice: "1000000" }),
                        after: expect.objectContaining({ duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" }),
                    }));
                    expect(recordContractInfoChangeInTransaction.mock.invocationCallOrder[0])
                        .toBeLessThan(commitTransaction.mock.invocationCallOrder[0]!);
                });

                it("compares the cut days and prices after a legacy period change without a decision", async () => {
                    const row = storedCutClient({
                        ...neverCut, duration: 20, fullPrice: "1000000", grant: "0", actualPrice: "1000000",
                    });
                    const record = {
                        id: caseId, babyId: null, status: "IN_PROGRESS",
                        startDate: storedStart, endDate: storedEnd, requiredSessionCount: 20,
                        currentRevisionId: null, currentUsableRevisionId: null, currentUsableDocumentVersion: null,
                        plannedSessions: null,
                    };
                    tx.service_record_case.findMany.mockImplementation(async () => [{ ...record }]);
                    tx.service_record_case.update.mockImplementation(async ({ data }) => Object.assign(record, data));
                    Object.assign(tx, {
                        service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
                    });
                    const lifecycle = new ServiceRecordLifecycleService(prismaService as unknown as PrismaService, holidayCalendar);
                    serviceRecordLifecycleService.ensureAllForClient.mockImplementation(lifecycle.ensureAllForClient.bind(lifecycle));
                    jest.spyOn(lifecycle, "recompute").mockImplementation(async () => record as never);
                    const clientNoteService = new ClientNoteService();
                    const recordChange = jest.spyOn(clientNoteService, "recordContractInfoChangeInTransaction").mockResolvedValue(undefined);
                    const save = createServiceWith({ clientNoteService }, { resolveInTransaction, applyTrimInTransaction });

                    await save.update(branchId, 1, { endDate: shortEnd });

                    expect(resolveInTransaction).not.toHaveBeenCalled();
                    expect(applyTrimInTransaction).not.toHaveBeenCalled();
                    expect(record.requiredSessionCount).toBe(18);
                    expect(row.duration).toBe(18);
                    expect(recordChange).toHaveBeenCalledTimes(1);
                    expect(recordChange).toHaveBeenCalledWith(tx, expect.objectContaining({
                        before: expect.objectContaining({ duration: 20, fullPrice: "1000000", grant: "0", actualPrice: "1000000" }),
                        after: expect.objectContaining({ duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" }),
                    }));
                });

                it("compares the same ten contract fields when a never-cut client's breast-pump flag changes", async () => {
                    const row = storedCutClient({ ...neverCut, breastPump: false });
                    const clientNoteService = new ClientNoteService();
                    const recordChange = jest.spyOn(clientNoteService, "recordContractInfoChangeInTransaction").mockResolvedValue(undefined);
                    const save = createServiceWith({ clientNoteService });

                    await save.update(branchId, 1, { breastPump: true });

                    expect(row.breastPump).toBe(true);
                    expect(recordChange).toHaveBeenCalledTimes(1);
                    const [, { before, after }] = recordChange.mock.calls[0]!;
                    const expected = Object.fromEntries(CONTRACT_INFO_FIELDS.map((field) => [field, row[field]]));
                    expect(before).toMatchObject(expected);
                    expect(after).toMatchObject(expected);
                });

                it.each([
                    [slide, slideResult, shortEnd],
                    [extend, extendResult, longEnd],
                ] as const)("keeps days, prices and originals when a $kind keeps the stored count", async (decision, result, endDate) => {
                    const record = { id: caseId, requiredSessionCount: 20 };
                    tx.service_record_case.findMany.mockImplementation(async ({ select }) =>
                        select?.requiredSessionCount ? [{ ...record }] : []);
                    serviceRecordLifecycleService.ensureAllForClient.mockResolvedValue([record]);
                    resolveInTransaction.mockResolvedValue(result);

                    await withEndDateChange.update(branchId, 1, { endDate, endDateChange: decision });

                    expect(tx.service_record_case.update).not.toHaveBeenCalled();
                    expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
                    const data = tx.client.updateMany.mock.calls[0]![0].data;
                    expect(data).toMatchObject({ duration: undefined, fullPrice: undefined, grant: undefined, actualPrice: undefined });
                    expect(Object.keys(data).filter((key) => key.startsWith("original"))).toEqual([]);
                });

                it("keeps days, prices and originals when the trim reports REQUEST_CONFLICT", async () => {
                    const record = { id: caseId, requiredSessionCount: 20 };
                    tx.service_record_case.findMany.mockImplementation(async ({ select }) =>
                        select?.requiredSessionCount ? [{ ...record }] : []);
                    const conflict = new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    applyTrimInTransaction.mockRejectedValue(conflict);

                    await expect(withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: trim })).rejects.toBe(conflict);

                    expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
                    const data = tx.client.updateMany.mock.calls[0]![0].data;
                    expect(data).toMatchObject({ duration: undefined, fullPrice: undefined, grant: undefined, actualPrice: undefined });
                    expect(Object.keys(data).filter((key) => key.startsWith("original"))).toEqual([]);
                    expect(commitTransaction).not.toHaveBeenCalled();
                });

                it.each([
                    [slide, slideResult, shortEnd],
                    [extend, extendResult, longEnd],
                ] as const)("does not apply a trim for a slide or an extend ($kind)", async (decision, result, endDate) => {
                    resolveInTransaction.mockResolvedValue(result);
                    await withEndDateChange.update(branchId, 1, { endDate, endDateChange: decision });
                    expect(applyTrimInTransaction).not.toHaveBeenCalled();
                    expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledTimes(1);
                });

                it("writes nothing when the trim is refused", async () => {
                    const conflict = stale();
                    applyTrimInTransaction.mockRejectedValue(conflict);
                    await expect(withEndDateChange.update(branchId, 1, { endDate: shortEnd, endDateChange: trim })).rejects.toBe(conflict);
                    expect(applyTrimInTransaction).toHaveBeenCalledTimes(1);
                    expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
                    expect(tx.service_record_case.update).not.toHaveBeenCalled();
                    expect(commitTransaction).not.toHaveBeenCalled();
                });
            });
        });
    });

    // ============================================
    // findAll
    // ============================================
    describe("findAll", () => {
        it("should delegate to listClientsUsecase and attach employee info", async () => {
            // Arrange
            const mockClients = [createClientEntity()];
            listClientsUsecase.execute.mockResolvedValue(mockClients);

            // Act
            const result = await service.findAll(branchId);

            // Assert
            expect(listClientsUsecase.execute).toHaveBeenCalledWith(branchId);
            expect(result).toHaveLength(1);
            expect(result[0]).toMatchObject({
                id: 1,
                name: "Test Client",
                primaryEmployee: null,
                secondaryEmployee: null,
                hasSigned: false,
            });
        });

        it("should load only the employee fields needed for client lists and tenant isolation", async () => {
            const client = createClientEntity();
            const primaryEmployee = { id: 55, name: "지원자 1", phone: "010-0000-1111" };
            const secondaryEmployee = { id: 66, name: "지원자 2", phone: "010-0000-2222" };
            listClientsUsecase.execute.mockResolvedValue([client]);
            prismaService.employee_schedule.findMany.mockResolvedValue([
                {
                    clientId: client.id,
                    primaryEmployee: { ...primaryEmployee, branchId },
                    secondaryEmployee: { ...secondaryEmployee, branchId },
                },
            ]);

            const [result] = await service.findAll(branchId);

            expect(result?.primaryEmployee).toStrictEqual(primaryEmployee);
            expect(result?.secondaryEmployee).toStrictEqual(secondaryEmployee);

            const employeeSelect = { id: true, name: true, phone: true, branchId: true };
            expect(prismaService.employee_schedule.findMany.mock.calls).toStrictEqual([[{
                where: {
                    clientId: { in: [client.id] },
                    branchId,
                    replaced: false,
                },
                include: {
                    primaryEmployee: { select: employeeSelect },
                    secondaryEmployee: { select: employeeSelect },
                },
            }]]);
        });

        it("should return null for a missing employee phone and a null secondary employee", async () => {
            const client = createClientEntity();
            const primaryEmployee = { id: 55, name: "지원자 1" };
            listClientsUsecase.execute.mockResolvedValue([client]);
            prismaService.employee_schedule.findMany.mockResolvedValue([
                {
                    clientId: client.id,
                    primaryEmployee: { ...primaryEmployee, branchId },
                    secondaryEmployee: null,
                },
            ]);

            const [result] = await service.findAll(branchId);

            expect(result?.primaryEmployee).toStrictEqual({ ...primaryEmployee, phone: null });
            expect(result?.secondaryEmployee).toBeNull();
        });

        it("flags each finalized stage from one batched finalized-case lookup", async () => {
            const clients = [1, 2, 3, 4, 5].map((id) => Object.assign(createClientEntity(), { id }));
            listClientsUsecase.execute.mockResolvedValue(clients);
            prismaService.service_record_case.findMany.mockImplementation(async ({ where }) => where.status?.in ? [
                { clientId: 1, status: "FINALIZING" },
                { clientId: 2, status: "DOCUMENTS_CREATED" },
                { clientId: 3, status: "COMPLETED" },
                { clientId: 4, status: "FINALIZATION_FAILED" },
            ] : []);

            const result = await service.findAll(branchId);

            // Only document generation locks the period. Every finalized stage asks to move the
            // sessions with a new start. Created and completed documents trigger the warning.
            expect(result.map((client) => [
                client.id,
                client.serviceRecordPeriodLocked,
                client.serviceRecordFinalized,
                client.serviceRecordCompleted,
            ])).toEqual([
                [1, true, true, false],
                [2, false, true, true],
                [3, false, true, true],
                [4, false, true, false],
                [5, false, false, false],
            ]);
            expect(prismaService.service_record_case.findMany.mock.calls.filter(([args]) => args.where.status?.in))
                .toHaveLength(1);
            expect(prismaService.service_record_case.findMany).toHaveBeenCalledWith({
                where: {
                    clientId: { in: [1, 2, 3, 4, 5] },
                    status: { in: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] },
                },
                select: { clientId: true, status: true },
            });
        });

        describe("servicePeriodMismatch", () => {
            const periodCase = (overrides: Partial<Pick<Prisma.service_record_caseGetPayload<{
                include: { baby: { select: { active: true } } };
            }>, "id" | "branchId" | "clientId" | "status" | "startDate" | "endDate" | "babyId" | "baby"
                | "requiredSessionCount" | "currentRevisionId" | "currentUsableRevisionId"
                | "currentUsableDocumentVersion" | "plannedSessions">> = {}) => ({
                id: "case-1",
                branchId,
                clientId: 1,
                status: "IN_PROGRESS",
                startDate: new Date("2026-03-16"),
                endDate: new Date("2026-03-20"),
                babyId: null,
                baby: null,
                requiredSessionCount: 5,
                currentRevisionId: null,
                currentUsableRevisionId: null,
                currentUsableDocumentVersion: null,
                plannedSessions: null,
                ...overrides,
            });

            const periodDay = (overrides: Partial<Pick<Prisma.service_record_dayGetPayload<object>,
                "id" | "branchId" | "serviceRecordCaseId" | "serviceDate" | "locked" | "periodMismatchKeptAt"
                | "caseSessionIndex" | "sessionIndex">> = {}) => ({
                id: "day-1",
                branchId,
                serviceRecordCaseId: "case-1",
                serviceDate: new Date("2026-03-21"),
                locked: true,
                periodMismatchKeptAt: null,
                caseSessionIndex: 5,
                sessionIndex: 1,
                ...overrides,
            });

            const stubCaseRead = (rows: ReturnType<typeof periodCase>[]) =>
                prismaService.service_record_case.findMany.mockImplementation(findManyFrom(rows));
            const stubDayRead = (rows: ReturnType<typeof periodDay>[]) =>
                prismaService.service_record_day.findMany.mockImplementation(findManyFrom(rows));
            const client = (id: number, allowSaturdayService = false) =>
                Object.assign(createClientEntity(), { id, allowSaturdayService });

            beforeEach(() => {
                listClientsUsecase.execute.mockResolvedValue([client(1)]);
                jest.mocked(holidayCalendar.forBranch).mockResolvedValue(branchCalendar2026([]));
            });

            // Verify the rows returned by the reader as well as the output bit. The
            // in-memory guard alone could hide an accidentally widened query.
            it.each([
                { name: "one day after the end", day: periodDay(), fetched: true, flag: true },
                { name: "seven days before the start", day: periodDay({ serviceDate: new Date("2026-03-09") }), fetched: true, flag: true },
                { name: "seven days after the end", day: periodDay({ serviceDate: new Date("2026-03-27") }), fetched: true, flag: true },
                { name: "kept", day: periodDay({ periodMismatchKeptAt: new Date("2026-03-22") }), fetched: false, flag: false },
                { name: "unlocked", day: periodDay({ locked: false }), fetched: false, flag: false },
                { name: "at the start", day: periodDay({ serviceDate: new Date("2026-03-16") }), fetched: false, flag: false },
                { name: "at the end", day: periodDay({ serviceDate: new Date("2026-03-20") }), fetched: false, flag: false },
                { name: "eight days before the start", day: periodDay({ serviceDate: new Date("2026-03-08") }), fetched: false, flag: false },
                { name: "eight days after the end", day: periodDay({ serviceDate: new Date("2026-03-28") }), fetched: false, flag: false },
                { name: "from a different case", day: periodDay({ serviceRecordCaseId: "other-case" }), fetched: false, flag: false },
                { name: "from a different branch", day: periodDay({ branchId: "org-2" }), fetched: false, flag: false },
                { name: "above the total", day: periodDay({ caseSessionIndex: 6 }), fetched: true, flag: false },
            ])("applies the day read filter to a day $name", async ({ day, fetched, flag }) => {
                stubCaseRead([periodCase()]);
                stubDayRead([day]);

                const [row] = await service.findAll(branchId);

                expect(await prismaService.service_record_day.findMany.mock.results[0]?.value).toEqual(fetched ? [day] : []);
                expect(row?.servicePeriodMismatch).toBe(flag);
            });

            it.each([
                ["kept", periodDay({ periodMismatchKeptAt: new Date("2026-03-22") })],
                ["unlocked", periodDay({ locked: false })],
                ["in the period", periodDay({ serviceDate: new Date("2026-03-18") })],
                ["eight days before the start", periodDay({ serviceDate: new Date("2026-03-08") })],
                ["eight days after the end", periodDay({ serviceDate: new Date("2026-03-28") })],
                ["above the total", periodDay({ caseSessionIndex: 6 })],
                ["below one", periodDay({ caseSessionIndex: 0 })],
                ["above the total using the fallback index", periodDay({ caseSessionIndex: null, sessionIndex: 6 })],
            ])("rechecks a day returned by Prisma that is %s", async (_name, day) => {
                stubCaseRead([periodCase()]);
                prismaService.service_record_day.findMany.mockResolvedValue([day]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(false);
            });

            it("uses the session index when the case session index is absent", async () => {
                stubCaseRead([periodCase()]);
                prismaService.service_record_day.findMany.mockResolvedValue([periodDay({ caseSessionIndex: null })]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(true);
            });

            it.each([
                ["FINALIZING", false],
                ["FINALIZATION_FAILED", false],
                ["DOCUMENTS_CREATED", false],
                ["COMPLETED", false],
                ["TERMINATED_REVIEW_REQUIRED", true],
                ["MIGRATION_REVIEW_REQUIRED", true],
            ])("checks period mismatch for %s only when the case is mutable", async (status, flag) => {
                stubCaseRead([periodCase({ status })]);
                stubDayRead([periodDay()]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(flag);
                expect(prismaService.service_record_day.findMany).toHaveBeenCalledTimes(flag ? 1 : 0);
            });

            it("does not read days for a retired baby", async () => {
                // The fixture is returned by the case reader, so this tests the in-memory filter.
                stubCaseRead([periodCase({ babyId: "retired-baby", baby: { active: false } })]);
                stubDayRead([periodDay()]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(false);
                expect(prismaService.service_record_day.findMany).not.toHaveBeenCalled();
            });

            it("flags the household when a non-retired sibling case qualifies", async () => {
                stubCaseRead([
                    periodCase({ babyId: "retired-baby", baby: { active: false } }),
                    periodCase({ id: "case-2", babyId: "active-baby", baby: { active: true } }),
                ]);
                const siblingDay = periodDay({ id: "day-2", serviceRecordCaseId: "case-2" });
                stubDayRead([periodDay(), siblingDay]);

                const [row] = await service.findAll(branchId);

                expect(await prismaService.service_record_day.findMany.mock.results[0]?.value).toEqual([siblingDay]);
                expect(row?.servicePeriodMismatch).toBe(true);
            });

            it("scopes the case read to the requested branch and client ids, returning a flag for each row", async () => {
                listClientsUsecase.execute.mockResolvedValue([client(1), client(2)]);
                const qualifyingCase = periodCase();
                stubCaseRead([
                    qualifyingCase,
                    periodCase({ id: "other-branch", branchId: "org-2", clientId: 2 }),
                    periodCase({ id: "not-requested", clientId: 3 }),
                ]);
                stubDayRead([periodDay(), periodDay({
                    id: "other-branch-day",
                    serviceRecordCaseId: "other-branch",
                })]);

                const rows = await service.findAll(branchId);

                expect(await prismaService.service_record_case.findMany.mock.results[1]?.value).toEqual([qualifyingCase]);
                expect(rows.map(({ id, servicePeriodMismatch }) => [id, servicePeriodMismatch])).toEqual([[1, true], [2, false]]);
            });

            it.each(["startDate", "endDate"] as const)("does not read cases without a %s", async (missingDate) => {
                stubCaseRead([periodCase({ [missingDate]: null })]);
                stubDayRead([periodDay()]);

                const [row] = await service.findAll(branchId);

                expect(await prismaService.service_record_case.findMany.mock.results[1]?.value).toEqual([]);
                expect(row?.servicePeriodMismatch).toBe(false);
                expect(prismaService.service_record_day.findMany).not.toHaveBeenCalled();
            });

            it.each([1, 3])("uses one mismatch case read and one day read for %i clients", async (size) => {
                const clients = [client(1), client(2), client(3)].slice(0, size);
                listClientsUsecase.execute.mockResolvedValue(clients);
                stubCaseRead(clients.map(({ id }) => periodCase({ id: `case-${id}`, clientId: id })));
                stubDayRead(clients.map(({ id }) => periodDay({ id: `day-${id}`, serviceRecordCaseId: `case-${id}` })));

                const rows = await service.findAll(branchId);

                expect(rows.map((row) => row.servicePeriodMismatch)).toEqual(clients.map(() => true));
                expect(prismaService.service_record_case.findMany).toHaveBeenCalledTimes(3); // Finalized, mismatch, and completion reads.
                expect(prismaService.service_record_day.findMany).toHaveBeenCalledTimes(1);
            });

            it("does not read days when the client has no service-record case", async () => {
                stubCaseRead([]);
                stubDayRead([]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(false);
                expect(prismaService.service_record_day.findMany).not.toHaveBeenCalled();
            });

            it("does not read cases or days for an empty client list", async () => {
                listClientsUsecase.execute.mockResolvedValue([]);
                stubCaseRead([]);
                stubDayRead([]);

                expect(await service.findAll(branchId)).toEqual([]);
                expect(prismaService.service_record_case.findMany).not.toHaveBeenCalled();
                expect(prismaService.service_record_day.findMany).not.toHaveBeenCalled();
            });

            it("uses the client's Saturday policy to count legacy sessions", async () => {
                listClientsUsecase.execute.mockResolvedValue([client(1), client(2, true)]);
                // Friday alone allows one session, but Friday + Saturday allows two.
                const dates = {
                    startDate: new Date("2026-03-20"), endDate: new Date("2026-03-21"), requiredSessionCount: null,
                };
                stubCaseRead([periodCase(dates), periodCase({ ...dates, id: "case-2", clientId: 2 })]);
                const day = { serviceDate: new Date("2026-03-22"), caseSessionIndex: 2 };
                stubDayRead([periodDay(day), periodDay({ ...day, id: "day-2", serviceRecordCaseId: "case-2" })]);

                const rows = await service.findAll(branchId);

                expect(rows.map((row) => row.servicePeriodMismatch)).toEqual([false, true]);
            });

            it("uses the authoritative total when it exceeds the calendar count", async () => {
                // Friday is the only business day in the period, but the case owes two sessions.
                stubCaseRead([periodCase({
                    startDate: new Date("2026-03-20"), endDate: new Date("2026-03-20"), requiredSessionCount: 2,
                })]);
                stubDayRead([periodDay({ caseSessionIndex: 2 })]);

                const [row] = await service.findAll(branchId);

                expect(row?.servicePeriodMismatch).toBe(true);
            });

            it("leaves an unsupported holiday year unflagged without losing other cases", async () => {
                listClientsUsecase.execute.mockResolvedValue([client(1), client(2)]);
                stubCaseRead([
                    periodCase({ startDate: new Date("2010-03-15"), endDate: new Date("2010-03-19"), requiredSessionCount: null }),
                    periodCase({ id: "case-2", clientId: 2 }),
                ]);
                stubDayRead([
                    periodDay({ serviceDate: new Date("2010-03-20"), caseSessionIndex: 1 }),
                    periodDay({ id: "day-2", serviceRecordCaseId: "case-2" }),
                ]);

                const rows = await service.findAll(branchId);

                expect(rows.map((row) => row.servicePeriodMismatch)).toEqual([false, true]);
            });
        });

        describe("hasSigned contract projection", () => {
            const clientWithDocument = () => {
                const client = createClientEntity();
                client.eDocId = "document-1";
                return client;
            };

            it("stays false while the customer signing step is current", async () => {
                listClientsUsecase.execute.mockResolvedValue([clientWithDocument()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "060", stepType: "05", stepName: "고객 서명" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.hasSigned).toBe(false);
            });

            it("is true when an in-progress document is at the provider review step", async () => {
                listClientsUsecase.execute.mockResolvedValue([clientWithDocument()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "070", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.hasSigned).toBe(true);
            });

            it("is true for a completed document even when step fields are absent", async () => {
                listClientsUsecase.execute.mockResolvedValue([clientWithDocument()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "003" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.hasSigned).toBe(true);
            });

            it("is true for 071 (reviewer rejection, 계약-04) on the provider-review step: the customer's signature is still valid", async () => {
                listClientsUsecase.execute.mockResolvedValue([clientWithDocument()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "071", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.hasSigned).toBe(true);
            });

            it.each(["042", "049", "080", "999"])(
                "fails closed for dead or unknown status %s",
                async (statusType) => {
                    listClientsUsecase.execute.mockResolvedValue([clientWithDocument()]);
                    prismaService.eformsign_doc.findMany.mockResolvedValue([
                        { clientId: 1, statusType, stepType: "06", stepName: "제공기관 확인" },
                    ]);

                    const [result] = await service.findAll(branchId);

                    expect(result?.hasSigned).toBe(false);
                },
            );

            it("fails closed when the client has no latest contract document", async () => {
                const client = clientWithDocument();
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([]);

                const [result] = await service.findAll(branchId);

                expect(result?.hasSigned).toBe(false);
            });
        });

        describe("voided (계약 파기) newest contract", () => {
            const VOIDED_AT = new Date("2026-07-10T00:00:00.000Z");

            // Service start 07-16 is inside the six-business-day send window from 07-13.
            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-07-13T00:00:00.000Z"));
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            const waitingClient = () => {
                const client = createClientEntity();
                client.eDocId = "document-1";
                client.serviceStatus = "waiting";
                client.startDate = new Date("2026-07-16T00:00:00.000Z");
                return client;
            };
            // Newest first, like the database order the helper relies on.
            const seedDocs = (...docs: Record<string, unknown>[]) => {
                listClientsUsecase.execute.mockResolvedValue([waitingClient()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue(
                    docs.map((doc) => ({ clientId: 1, voidedAt: null, permanentPurgeRequestedAt: null, ...doc })),
                );
            };

            it("selects the void column so the per-client status can read it", async () => {
                seedDocs({ documentId: "doc", statusType: "003" });

                await service.findAll(branchId);

                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledWith(
                    expect.objectContaining({ select: expect.objectContaining({ voidedAt: true }) }),
                );
            });

            it("reads a voided newest contract as voided, not signed, and needing a contract, even with an older signed one", async () => {
                seedDocs(
                    { documentId: "newest-voided", statusType: "003", voidedAt: VOIDED_AT },
                    { documentId: "older-signed", statusType: "003" },
                );

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("voided");
                expect(result?.hasSigned).toBe(false);
                expect(result?.latestContractDocumentId).toBe("newest-voided");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
                expect(result?.actionRequired).not.toBeNull();
            });

            it.each(["060", "041", "040", "070", "003", "042"])(
                "reads a voided %s newest document as voided whatever its eformsign code says",
                async (statusType) => {
                    seedDocs({ documentId: "voided", statusType, stepType: "06", stepName: "제공기관 확인", voidedAt: VOIDED_AT });

                    const [result] = await service.findAll(branchId);

                    expect(result?.documentStatus).toBe("voided");
                    expect(result?.hasSigned).toBe(false);
                },
            );

            it("lets purge-requested win over voided: the status stays deleted", async () => {
                seedDocs({
                    documentId: "purged-voided",
                    statusType: "003",
                    voidedAt: VOIDED_AT,
                    permanentPurgeRequestedAt: new Date("2026-07-11T00:00:00.000Z"),
                });

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("deleted");
                expect(result?.hasSigned).toBe(false);
            });

            it("control: the same newest documents without a void keep their previous status and hasSigned", async () => {
                seedDocs({ documentId: "doc", statusType: "003" });
                const [completed] = await service.findAll(branchId);
                expect(completed?.documentStatus).toBe("completed");
                expect(completed?.hasSigned).toBe(true);
                expect(completed?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
                expect(completed?.actionRequired).toBeNull();

                seedDocs({ documentId: "doc", statusType: "060", stepType: "05", stepName: "고객 서명" });
                const [requested] = await service.findAll(branchId);
                expect(requested?.documentStatus).toBe("requested");
                expect(requested?.hasSigned).toBe(false);

                seedDocs({ documentId: "doc", statusType: "042" });
                const [revoked] = await service.findAll(branchId);
                expect(revoked?.documentStatus).toBe("revoked");
            });

            it("reads a reviewer-step temp save (001/06) like 070, and other 001 as before", async () => {
                seedDocs({ documentId: "doc", statusType: "001", stepType: "06", stepName: "검토자 1" });
                const [review] = await service.findAll(branchId);
                expect(review?.documentStatus).toBe("requested");
                expect(review?.hasSigned).toBe(true);

                seedDocs({ documentId: "doc", statusType: "001", stepType: "00", stepName: "" });
                const [draft] = await service.findAll(branchId);
                expect(draft?.documentStatus).toBe("created");
                expect(draft?.hasSigned).toBe(false);
            });

            it("control: a voided OLDER document does not affect a live newest one (no skipping either way)", async () => {
                seedDocs(
                    { documentId: "newest-live", statusType: "003" },
                    { documentId: "older-voided", statusType: "003", voidedAt: VOIDED_AT },
                );

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("completed");
                expect(result?.hasSigned).toBe(true);
                expect(result?.latestContractDocumentId).toBe("newest-live");
            });
        });

        describe("contract required badge", () => {
            const createWaitingClient = (startDate: string, eDocId: string | null = null) =>
                new ClientEntity(
                    1,
                    "Test Client",
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    new Date(`${startDate}T00:00:00.000Z`),
                    new Date("2026-08-31T00:00:00.000Z"),
                    false,
                    true,
                    null,
                    "waiting",
                    false,
                    eDocId,
                    null, null, null, null, false, null, undefined, new Date("2026-01-01"),
                );

            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-07-13T00:00:00.000Z"));
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it("should show contract required from exactly three business days before service start", async () => {
                listClientsUsecase.execute.mockResolvedValue([createWaitingClient("2026-07-16")]);

                const [client] = await service.findAll(branchId);

                expect(client?.badges[0]?.key).toBe("contract_required");
            });

            // 2026-07-17 is 제헌절, so these calendar dates are deliberately not
            // the same distance in business days.
            it("should show contract required at exactly six business days before start when unsent", async () => {
                listClientsUsecase.execute.mockResolvedValue([createWaitingClient("2026-07-22")]);

                const [client] = await service.findAll(branchId);

                expect(client?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should hide contract required more than six business days before service start", async () => {
                listClientsUsecase.execute.mockResolvedValue([createWaitingClient("2026-07-23")]);

                const [client] = await service.findAll(branchId);

                expect(client?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should hide contract required once an active document exists, even unsigned", async () => {
                const client = createWaitingClient("2026-07-22", "sent-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "060", stepType: "02", stepName: "이용자 서명" },
                ]);

                const [result] = await service.findAll(branchId);

                // "060" (requested) is an active document — no signal even though unsigned.
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should hide contract required after the contract is completed", async () => {
                const client = createWaitingClient("2026-07-16", "completed-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "003" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should hide contract required once the customer signed and only provider review remains", async () => {
                const client = createWaitingClient("2026-07-16", "signed-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "070", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("requested");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should not show contract required while an unsigned document is still active", async () => {
                const client = createWaitingClient("2026-07-16", "awaiting-signature-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "060", stepType: "02", stepName: "이용자 서명" },
                ]);

                const [result] = await service.findAll(branchId);

                // A sent-but-unsigned contract no longer gets flagged.
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should not show contract required for a document at 071 (reviewer rejection, 계약-04): it is a live contract", async () => {
                const client = createWaitingClient("2026-07-16", "reviewer-rejected-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "071", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("requested");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should show contract required when a document rejected at the review step is the latest", async () => {
                const client = createWaitingClient("2026-07-16", "rejected-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "061", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("rejected");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should show contract required when the only document was revoked, even though eDocId is still set", async () => {
                const client = createWaitingClient("2026-07-16", "revoked-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "042" },
                ]);

                const [result] = await service.findAll(branchId);

                // The client's own eDocId still points at the cancelled document, but a
                // revoked document is a dead document — it must not suppress the badge.
                expect(result?.eDocId).toBe("revoked-document");
                expect(result?.documentStatus).toBe("revoked");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should read a cancellation-requested (040) document as revoke_requested and keep it a live contract", async () => {
                const client = createWaitingClient("2026-07-16", "revoke-requested-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "040" },
                ]);

                const [result] = await service.findAll(branchId);

                // 040 is a pending request, not a cancellation: eformsign may still refuse it.
                expect(result?.documentStatus).toBe("revoke_requested");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
                expect(result?.actionRequired).toBeNull();
            });

            it.each([
                ["040", "revoke_requested"],
                ["045", "revoke_requested"],
                ["041", "requested"],
                ["060", "requested"],
                ["063", "requested"],
                ["064", "requested"],
                ["070", "requested"],
                ["042", "revoked"],
                ["090", "revoked"],
                ["099", "deleted"],
                ["062", "completed"],
                ["050", "completed"],
            ])("should map eformsign %s to client documentStatus %s", async (statusType, documentStatus) => {
                listClientsUsecase.execute.mockResolvedValue([
                    createWaitingClient("2026-07-16", "doc"),
                ]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([{ clientId: 1, statusType }]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe(documentStatus);
            });

            it.each(["040", "045", "041", "060", "063", "064"])(
                "should keep a %s document a live contract: no 계약서 필요 badge, no action required",
                async (statusType) => {
                    listClientsUsecase.execute.mockResolvedValue([
                        createWaitingClient("2026-07-16", "doc"),
                    ]);
                    prismaService.eformsign_doc.findMany.mockResolvedValue([{ clientId: 1, statusType }]);

                    const [result] = await service.findAll(branchId);

                    expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
                    expect(result?.actionRequired).toBeNull();
                },
            );

            it.each(["042", "090"])("should still flag 계약서 필요 for a %s (revoked) document", async (statusType) => {
                listClientsUsecase.execute.mockResolvedValue([
                    createWaitingClient("2026-07-16", "doc"),
                ]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([{ clientId: 1, statusType }]);

                const [result] = await service.findAll(branchId);

                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should read a signed-and-revoke-requested document as revoke_requested", async () => {
                const client = createWaitingClient("2026-07-16", "revoke-requested-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "040", stepType: "06", stepName: "제공기관 확인" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("revoke_requested");
            });

            it.each([
                ["060", "requested"],
                ["042", "revoked"],
            ])("should read a later %s after a 040 as %s", async (laterStatusType, documentStatus) => {
                listClientsUsecase.execute.mockResolvedValue([
                    createWaitingClient("2026-07-16", "doc"),
                ]);
                // Newest first: the refused (060) or completed (042) cancellation is the latest row.
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, documentId: "doc", statusType: laterStatusType },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe(documentStatus);
            });

            it.each(["042", "090"])("should keep %s as revoked", async (statusType) => {
                listClientsUsecase.execute.mockResolvedValue([
                    createWaitingClient("2026-07-16", "doc"),
                ]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([{ clientId: 1, statusType }]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("revoked");
            });

            it("should preserve a completed lifecycle status while its mirror is syncing", async () => {
                const client = createWaitingClient("2026-07-16", "completed-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "003" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("completed");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledWith({
                    where: {
                        clientId: { in: [1] },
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
                        clientId: true,
                        documentId: true,
                        statusType: true,
                        stepType: true,
                        stepName: true,
                        detailPayload: true,
                        permanentPurgeRequestedAt: true,
                        voidedAt: true,
                        documentKind: true,
                        serviceRecordCaseId: true,
                        templateId: true,
                    },
                });
            });

            it("should not fall back to an older completed contract when the newest mirror artifacts are not ready", async () => {
                const client = createWaitingClient("2026-07-16", "new-requested-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "060" },
                    { clientId: 1, statusType: "003" },
                ]);

                const [result] = await service.findAll(branchId);

                // Proves no fallback to the older completed doc: had it fallen back,
                // documentStatus would read "completed" instead of "requested".
                // "060"/requested is itself an active document, so no badge either way.
                expect(result?.documentStatus).toBe("requested");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it("should not fall back to an older completed contract when the newest contract is deleted", async () => {
                const client = createWaitingClient("2026-07-16", "deleted-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "049", permanentPurgeRequestedAt: null },
                    { clientId: 1, statusType: "003", permanentPurgeRequestedAt: null },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBe("deleted");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should ignore legacy service-record rows when choosing the latest contract", async () => {
                const client = createWaitingClient("2026-07-16", "requested-contract");
                listClientsUsecase.execute.mockResolvedValue([client]);
                configService.get.mockImplementation((key: string) =>
                    key === "EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID"
                        ? "service-record-template"
                        : undefined);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    {
                        clientId: 1,
                        statusType: "003",
                        documentKind: null,
                        serviceRecordCaseId: "case-1",
                        templateId: null,
                    },
                    {
                        clientId: 1,
                        statusType: "003",
                        documentKind: null,
                        serviceRecordCaseId: null,
                        templateId: "service-record-template",
                    },
                    {
                        clientId: 1,
                        statusType: "060",
                        documentKind: "contract",
                        serviceRecordCaseId: null,
                        templateId: "contract-template",
                    },
                ]);

                const [result] = await service.findAll(branchId);

                // The correctly-identified contract row ("060"/requested) is itself an
                // active document, so no badge — but the assertion proves the two
                // service-record rows were skipped, not that a badge should show.
                expect(result?.documentStatus).toBe("requested");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            });

            it.each([
                ["003", "completed"],
                ["060", "requested"],
            ])("pairs the latest contract ID with its %s status despite a stale pin", async (statusType, documentStatus) => {
                listClientsUsecase.execute.mockResolvedValue([
                    createWaitingClient("2026-07-16", "old-document"),
                ]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, documentId: "latest-document", statusType },
                    { clientId: 1, documentId: "old-document", statusType: "080" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result).toMatchObject({
                    eDocId: "old-document",
                    latestContractDocumentId: "latest-document",
                    documentStatus,
                });
            });

            it("should use the latest contract instead of the pinned eDocId for the badge", async () => {
                const client = createWaitingClient("2026-07-16", "old-rejected-document");
                listClientsUsecase.execute.mockResolvedValue([client]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "003" },
                    { clientId: 1, statusType: "080" },
                ]);

                const [result] = await service.findAll(branchId);

                expect(result?.eDocId).toBe("old-rejected-document");
                expect(result?.documentStatus).toBe("completed");
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledWith({
                    where: {
                        clientId: { in: [1] },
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
                        clientId: true,
                        documentId: true,
                        statusType: true,
                        stepType: true,
                        stepName: true,
                        detailPayload: true,
                        permanentPurgeRequestedAt: true,
                        voidedAt: true,
                        documentKind: true,
                        serviceRecordCaseId: true,
                        templateId: true,
                    },
                });
                expect(prismaService.eformsign_doc.findMany).toHaveBeenCalledTimes(1);
            });

            it("should keep the existing badge behavior when the client has no contract documents", async () => {
                listClientsUsecase.execute.mockResolvedValue([createWaitingClient("2026-07-16")]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([]);

                const [result] = await service.findAll(branchId);

                expect(result?.documentStatus).toBeNull();
                expect(result).toHaveProperty("latestContractDocumentId", null);
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });

            it("should keep showing contract required after service starts", async () => {
                listClientsUsecase.execute.mockResolvedValue([createWaitingClient("2026-07-10")]);

                const [client] = await service.findAll(branchId);

                expect(client?.badges[0]?.key).toBe("contract_required");
            });

            it("should show a neutral pre-booking badge without requiring a contract", async () => {
                const preBookingClient = createWaitingClient("2026-07-16");
                preBookingClient.startDate = null;
                preBookingClient.endDate = null;
                preBookingClient.serviceStatus = "pre_booking";
                listClientsUsecase.execute.mockResolvedValue([preBookingClient]);

                const [client] = await service.findAll(branchId);

                expect(client?.badges).toEqual([
                    expect.objectContaining({
                        key: "service_status",
                        status: "preBooking",
                        label: "예약 전",
                        tone: "neutral",
                    }),
                ]);
            });
        });

        // Ported from the deleted frontend copy (lib/client/action-required.ts).
        // The dashboard now renders this value instead of recomputing it.
        describe("actionRequired", () => {
            const createClient = (
                startDate: string,
                eDocId: string | null,
                serviceStatus = "active",
            ) => {
                const client = new ClientEntity(
                    1,
                    "Test Client",
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    new Date(`${startDate}T00:00:00.000Z`),
                    new Date("2026-04-04T00:00:00.000Z"),
                    false,
                    true,
                    null,
                    serviceStatus,
                    false,
                    eDocId,
                    null, null, null, null, false, null, undefined,
                    serviceStatus === "pre_booking" ? null : new Date("2026-01-01"),
                );
                return client;
            };

            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
                prismaService.eformsign_doc.findMany.mockResolvedValue([]);
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            const actionRequiredFor = async (client: ClientEntity) => {
                listClientsUsecase.execute.mockResolvedValue([client]);
                const [result] = await service.findAll(branchId);
                return result?.actionRequired ?? null;
            };

            it("returns no action for a pre-booking client even if a start date is present", async () => {
                const client = createClient("2026-07-15", null, "pre_booking");

                expect(await actionRequiredFor(client)).toBeNull();
            });

            it("returns replacement requested with highest priority", async () => {
                const client = createClient("2026-03-30", "doc-1", "replacement_requested");

                expect(await actionRequiredFor(client)).toEqual({ reason: "교체 요청", priority: 1 });
            });

            it("returns send required when start date is within 6 days and document is not sent", async () => {
                const client = createClient("2026-03-23", null);

                expect(await actionRequiredFor(client)).toEqual({ reason: "발송 필요", priority: 3 });
            });

            it("keeps send required even when service starts in 2 days if document is not sent", async () => {
                const client = createClient("2026-03-19", null);

                expect(await actionRequiredFor(client)).toEqual({ reason: "발송 필요", priority: 3 });
            });

            it("returns no action when an active document is sent but still unsigned", async () => {
                const client = createClient("2026-03-19", "doc-1");
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "010", stepType: "02", stepName: "이용자 서명" },
                ]);

                // "010" (created) is an active document — no signal even close to start.
                expect(await actionRequiredFor(client)).toBeNull();
            });

            it("does not return send required beyond the 6-business-day threshold", async () => {
                const client = createClient("2026-04-30", null);

                expect(await actionRequiredFor(client)).toBeNull();
            });

            it("counts the send window with the branch calendar", async () => {
                // 2026-03-26 is 7 business days out, so no send alert; a branch day off on
                // 2026-03-20 pulls it to 6 and the alert appears.
                const client = createClient("2026-03-26", null);
                expect(await actionRequiredFor(client)).toBeNull();

                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar2026(["2026-03-20"]));
                expect(await actionRequiredFor(client)).toEqual({ reason: "발송 필요", priority: 3 });
            });

            it("counts the window in business days, not calendar days", async () => {
                // 2026-03-22 is 5 calendar days out but only 3 business days.
                const client = createClient("2026-03-22", null);

                expect(await actionRequiredFor(client)).toEqual({ reason: "발송 필요", priority: 3 });
            });

            it("does not return action required for completed documents", async () => {
                const client = createClient("2026-03-18", "doc-1");
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "003", stepType: "06", stepName: "제공기관 확인" },
                ]);

                expect(await actionRequiredFor(client)).toBeNull();
            });

            it("does not return signature required once the customer signed and only provider review remains", async () => {
                const client = createClient("2026-03-18", "doc-1");
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "070", stepType: "06", stepName: "제공기관 확인" },
                ]);

                expect(await actionRequiredFor(client)).toBeNull();
            });

            it("flags a client whose service status is unset", async () => {
                const client = createClient("2026-03-18", null, null as unknown as string);

                expect(await actionRequiredFor(client)).toEqual({ reason: "발송 필요", priority: 3 });
            });

            it("keeps the contract badge on a replacement-requested client with no contract", async () => {
                const client = createClient("2026-03-18", null, "replacement_requested");
                listClientsUsecase.execute.mockResolvedValue([client]);

                const [result] = await service.findAll(branchId);

                // 교체 요청 outranks it in the list, but the contract is still missing.
                expect(result?.actionRequired).toEqual({ reason: "교체 요청", priority: 1 });
                expect(result?.badges.some((badge) => badge.key === "contract_required")).toBe(true);
            });
        });

        // The dashboard counts the badge while the list renders actionRequired,
        // so the two must switch on at the same moment.
        describe("badge and actionRequired agreement", () => {
            const cases = [
                { label: "unsent, inside the send window", startDate: "2026-03-18", eDocId: null },
                { label: "unsent, outside the send window", startDate: "2026-04-30", eDocId: null },
                { label: "sent, inside the signature window", startDate: "2026-03-18", eDocId: "doc-1" },
                { label: "sent, outside the signature window", startDate: "2026-03-27", eDocId: "doc-1" },
            ];

            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType: "060", stepType: "02", stepName: "이용자 서명" },
                ]);
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it.each(cases)("agrees when $label", async ({ startDate, eDocId }) => {
                listClientsUsecase.execute.mockResolvedValue([
                    new ClientEntity(
                        1, "Test Client", null, null, null, null, null, null, null,
                        new Date(`${startDate}T00:00:00.000Z`),
                        new Date("2026-05-30T00:00:00.000Z"),
                        false, true, null, "active", false, eDocId,
                    ),
                ]);

                const [result] = await service.findAll(branchId);
                const hasBadge = result?.badges.some((badge) => badge.key === "contract_required");

                expect(hasBadge).toBe(result?.actionRequired !== null);
            });
        });
    });

    // ============================================
    // findById
    // ============================================
    // ============================================
    // getActionRequiredAlerts (sidebar feed)
    // ============================================
    describe("getActionRequiredAlerts", () => {
        const alertClient = (overrides: Record<string, unknown> = {}) => ({
            id: 1,
            name: "Test Client",
            createdAt: new Date("2026-03-01T00:00:00.000Z"),
            startDate: new Date("2026-03-18T00:00:00.000Z"),
            endDate: new Date("2026-04-04T00:00:00.000Z"),
            serviceStatus: "active",
            eDocId: "doc-1",
            bookingConfirmedAt: new Date("2026-01-01"),
            ...overrides,
        });

        beforeEach(() => {
            jest.useFakeTimers();
            jest.setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
            prismaService.eformsign_doc.findMany.mockResolvedValue([]);
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it("drops the alert while an active document is unsigned", async () => {
            prismaService.client.findMany.mockResolvedValue([alertClient()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, statusType: "060", stepType: "02", stepName: "이용자 서명" },
            ]);

            // "060" (requested) is an active document — a sent-but-unsigned
            // contract no longer raises an alert.
            expect(await service.getActionRequiredAlerts(branchId)).toEqual([]);
        });

        it("drops the alert once the customer signed and only provider review remains", async () => {
            prismaService.client.findMany.mockResolvedValue([alertClient()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, statusType: "070", stepType: "06", stepName: "제공기관 확인" },
            ]);

            expect(await service.getActionRequiredAlerts(branchId)).toEqual([]);
        });

        it.each(["040", "045", "041"])(
            "drops the alert while the latest contract is %s (revoke requested / refused revoke)",
            async (statusType) => {
                prismaService.client.findMany.mockResolvedValue([alertClient()]);
                prismaService.eformsign_doc.findMany.mockResolvedValue([
                    { clientId: 1, statusType },
                ]);

                expect(await service.getActionRequiredAlerts(branchId)).toEqual([]);
            },
        );

        it("reads the latest contract rather than the document pinned by eDocId", async () => {
            prismaService.client.findMany.mockResolvedValue([alertClient()]);
            // Newest first: the latest document was revoked even though an older
            // one had completed — the client needs a new contract sent.
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, statusType: "042" },
                { clientId: 1, statusType: "003" },
            ]);

            const alerts = await service.getActionRequiredAlerts(branchId);

            expect(alerts).toEqual([
                expect.objectContaining({ reason: "발송 필요", priority: 3 }),
            ]);
        });

        it("uses one branch calendar for both the scan cutoff and the per-client decision", async () => {
            const lteOf = (): Date => {
                const where = prismaService.client.findMany.mock.calls.at(-1)![0].where;
                return where.OR[1].startDate.lt as Date;
            };
            const client = alertClient({ eDocId: null, startDate: new Date("2026-03-26T00:00:00.000Z") });
            prismaService.client.findMany.mockResolvedValue([client]);

            // 2026-03-26 is 7 business days out: beyond both the cutoff and the threshold.
            expect(await service.getActionRequiredAlerts(branchId)).toEqual([]);
            const builtinCutoff = lteOf();

            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar2026(["2026-03-20"]));
            const alerts = await service.getActionRequiredAlerts(branchId);

            expect(alerts).toEqual([expect.objectContaining({ reason: "발송 필요", priority: 3 })]);
            expect(lteOf().getTime()).toBeGreaterThan(builtinCutoff.getTime());
            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId);
        });

        // 2026-09-30T16:30:00Z is 2026-10-01 01:30 in Korea. A UTC server must still
        // count business days from the Korean date (Oct 1), not from Sep 30.
        // 2026-10-01T03:00:00Z (12:00 KST) is the control: both readings agree.
        // Stored start dates are calendar dates held as UTC midnight, so the filter is
        // judged by which of those it admits, not by one particular lte/lt form.
        describe.each([
            ["2026-09-30T16:30:00.000Z", "just after Korean midnight"],
            ["2026-10-01T03:00:00.000Z", "midday in Korea (control)"],
        ])("send-window cutoff at %s (%s)", (instant) => {
            it("admits start dates up to the 6th business day after the Korean date, no later", async () => {
                jest.setSystemTime(new Date(instant));
                prismaService.client.findMany.mockResolvedValue([]);

                await service.getActionRequiredAlerts(branchId);

                const where = prismaService.client.findMany.mock.calls.at(-1)![0].where;
                const { lt } = where.OR[1].startDate as { lt: Date };
                const admits = (calendarDate: string) =>
                    new Date(`${calendarDate}T00:00:00.000Z`).getTime() < lt.getTime();
                // 2026-10-01 (KST) + 6 business days over the built-in holidays = 2026-10-13.
                expect(admits("2026-10-12")).toBe(true);
                expect(admits("2026-10-13")).toBe(true);
                expect(admits("2026-10-14")).toBe(false);
            });
        });

        it("stores the cutoff as the UTC-midnight Date of the business day just past the window", async () => {
            jest.setSystemTime(new Date("2026-09-30T16:30:00.000Z"));
            prismaService.client.findMany.mockResolvedValue([]);

            await service.getActionRequiredAlerts(branchId);

            const where = prismaService.client.findMany.mock.calls.at(-1)![0].where;
            expect(where.OR[1].startDate).toEqual({ lt: new Date("2026-10-14T00:00:00.000Z") });
        });

        // 2026-03-12 (Thu) + 6 business days = 2026-03-20 (Fri). A start on Saturday 03-21
        // is still 6 business days out, so it is due — the scan must not drop it.
        it("scans a weekend start that the per-client decision counts as inside the window", async () => {
            jest.setSystemTime(new Date("2026-03-12T03:00:00.000Z"));
            prismaService.client.findMany.mockResolvedValue([
                alertClient({ eDocId: null, startDate: new Date("2026-03-21T00:00:00.000Z") }),
            ]);

            const alerts = await service.getActionRequiredAlerts(branchId);

            expect(alerts).toEqual([expect.objectContaining({ reason: "발송 필요", priority: 3 })]);
            const where = prismaService.client.findMany.mock.calls.at(-1)![0].where;
            const { lt } = where.OR[1].startDate as { lt: Date };
            expect(new Date("2026-03-21T00:00:00.000Z").getTime()).toBeLessThan(lt.getTime());
            expect(new Date("2026-03-23T00:00:00.000Z").getTime()).toBeGreaterThanOrEqual(lt.getTime());
        });

        it("reports 발송 필요 when no document has been sent", async () => {
            prismaService.client.findMany.mockResolvedValue([
                alertClient({ eDocId: null, startDate: new Date("2026-03-20T00:00:00.000Z") }),
            ]);

            const alerts = await service.getActionRequiredAlerts(branchId);

            expect(alerts).toEqual([
                expect.objectContaining({ reason: "발송 필요", priority: 3 }),
            ]);
        });

        it.each(["pre_booking"])("scans confirmed dated clients with stale stored %s but excludes unconfirmed clients", async (serviceStatus) => {
            const rows = [
                alertClient({ id: 1, branchId, serviceStatus, eDocId: null }),
                alertClient({ id: 2, branchId, serviceStatus: "waiting", bookingConfirmedAt: null, eDocId: null }),
            ];
            prismaService.client.findMany.mockImplementation(findManyFrom(rows));

            expect(await service.getActionRequiredAlerts(branchId)).toEqual([
                expect.objectContaining({ id: 1, reason: "발송 필요" }),
            ]);
        });

        it("keeps finished clients from crowding a waiting client's alert out of the scan window", async () => {
            const finishedClientCount = 12;
            const waitingClientId = finishedClientCount + 1;
            const rows = [
                alertClient({ id: waitingClientId, branchId, serviceStatus: "waiting", eDocId: null }),
                ...Array.from({ length: finishedClientCount }, (_, index) => alertClient({
                    id: index + 1,
                    branchId,
                    serviceStatus: "completed",
                    createdAt: new Date(`2026-03-${String(index + 2).padStart(2, "0")}T00:00:00.000Z`),
                    startDate: new Date("2026-02-02T00:00:00.000Z"),
                    endDate: new Date("2026-02-20T00:00:00.000Z"),
                    eDocId: null,
                })),
            ];
            prismaService.client.findMany.mockImplementation(async (args: {
                where: Record<string, unknown>;
                orderBy: { createdAt: "asc" | "desc" };
                take: number;
            }) => rows
                .filter((row) => matchesWhere(row, args.where))
                .sort((left, right) => args.orderBy.createdAt === "desc"
                    ? right.createdAt.getTime() - left.createdAt.getTime()
                    : left.createdAt.getTime() - right.createdAt.getTime())
                .slice(0, args.take));

            expect(await service.getActionRequiredAlerts(branchId)).toEqual([
                expect.objectContaining({ id: waitingClientId, reason: "발송 필요" }),
            ]);
        });

        it("sorts by priority and honours the limit", async () => {
            prismaService.client.findMany.mockResolvedValue([
                alertClient({ id: 1, eDocId: null, startDate: new Date("2026-03-20T00:00:00.000Z") }),
                alertClient({ id: 2, serviceStatus: "replacement_requested" }),
            ]);

            const alerts = await service.getActionRequiredAlerts(branchId, 1);

            expect(alerts).toEqual([
                expect.objectContaining({ id: 2, reason: "교체 요청", priority: 1 }),
            ]);
        });
    });

    // ============================================
    // getDashboardDue (dashboard due list and counts)
    // ============================================
    describe("getDashboardDue", () => {
        const now = new Date("2026-12-01T15:30:00.000Z");
        const counts = { starting: 4, ending: 2, total: 6 };
        const stats = {
            activeClients: 8,
            contractsNotSent: 2,
            contractsPendingSignature: 1,
            upcomingThisMonth: 4,
            upcomingNextMonth: 3,
        };

        const candidate = (
            id: number,
            serviceStatus: string,
            startDate: string,
            endDate: string,
            { confirmed = true, saturday = false } = {},
        ) => ({
            id,
            serviceStatus,
            startDate: new Date(startDate),
            endDate: new Date(endDate),
            bookingConfirmedAt: confirmed ? new Date("2026-11-01") : null,
            allowSaturdayService: saturday,
            allowSundayService: false,
            allowHolidayService: false,
        });

        const candidates = [
            candidate(12, "waiting", "2026-12-07", "2026-12-20"),
            candidate(11, "waiting", "2026-12-04", "2026-12-18"),
            candidate(10, "waiting", "2026-12-03", "2026-12-17", { confirmed: false }),
            candidate(9, "waiting", "2026-12-02", "2026-12-04"),
            candidate(7, "waiting", "2026-12-08", "2026-12-22"),
            candidate(6, "waiting", "2026-11-20", "2026-12-07"),
            candidate(5, "active", "2026-11-20", "2026-12-07", { saturday: true }),
            candidate(4, "active", "2026-11-20", "2026-12-05"),
            candidate(2, "terminated", "2026-12-03", "2026-12-17"),
        ];

        let getStatsWithRecordCompletion: jest.SpiedFunction<ClientService["getStatsWithRecordCompletion"]>;
        let fullRecords: ClientEntity[];

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(now);
            getStatsWithRecordCompletion = jest.spyOn(
                service as unknown as {
                    getStatsWithRecordCompletion: ClientService["getStatsWithRecordCompletion"];
                },
                "getStatsWithRecordCompletion",
            ).mockResolvedValue({ stats, recordCompletion: new Map() });
            jest.mocked(holidayCalendar.forBranch).mockResolvedValue(branchCalendar2026([]));
            clientRepository.findDashboardDueCandidates.mockResolvedValue(candidates);
            fullRecords = candidates.map((row) => ClientMapper.toDomain({
                ...createClientEntity(),
                ...row,
                name: `Client ${row.id}`,
                branchId,
                copaymentReceivedDate: null,
            }));
            clientRepository.findByIds.mockImplementation(async (_branchId, ids) =>
                fullRecords.filter((client) => ids.includes(client.id)),
            );
        });

        afterEach(() => {
            getStatsWithRecordCompletion.mockRestore();
            jest.useRealTimers();
        });

        it("returns branch-wide counts and ordered due rows using the effective status", async () => {
            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(result).toMatchObject({
                asOf: "2026-12-02",
                windowBusinessDays: 3,
                stats,
                counts,
                total: 6,
                page: 1,
                limit: 50,
                totalPages: 1,
            });
            expect(getStatsWithRecordCompletion).toHaveBeenCalledWith(branchId, now);
            expect(clientRepository.findDashboardDueCandidates).toHaveBeenCalledWith(branchId, now);
            expect(result.data.map((row) => row.servicePeriodMismatch)).toEqual([false, false, false, false, false, false]);
            expect(result.data.map(({ id, due }) => ({ id, due }))).toEqual([
                { id: 9, due: { group: "starting", date: "2026-12-02", businessDaysLeft: 0 } },
                { id: 10, due: { group: "starting", date: "2026-12-03", businessDaysLeft: 1 } },
                { id: 11, due: { group: "starting", date: "2026-12-04", businessDaysLeft: 2 } },
                { id: 12, due: { group: "starting", date: "2026-12-07", businessDaysLeft: 3 } },
                { id: 4, due: { group: "ending", date: "2026-12-05", businessDaysLeft: 2 } },
                { id: 6, due: { group: "ending", date: "2026-12-07", businessDaysLeft: 3 } },
            ]);
        });

        it("loads only the requested page and keeps selection order when records arrive out of order", async () => {
            const result = await service.getDashboardDue(branchId, { page: 2, limit: 4 });

            expect(clientRepository.findByIds).toHaveBeenCalledTimes(1);
            expect(clientRepository.findByIds).toHaveBeenCalledWith(branchId, [4, 6]);
            expect(result.data.map((client) => client.id)).toEqual([4, 6]);
            expect(result).toMatchObject({ counts, total: 6, page: 2, limit: 4, totalPages: 2 });
        });

        it("returns an empty page past the end with the same counts", async () => {
            const result = await service.getDashboardDue(branchId, { page: 3, limit: 4 });

            expect(result).toMatchObject({ counts, data: [], total: 6, page: 3, limit: 4, totalPages: 2 });
            expect(clientRepository.findByIds).not.toHaveBeenCalled();
        });

        it("omits a record that disappears after selection and preserves the counts", async () => {
            fullRecords = fullRecords.filter((client) => client.id === 6);

            const result = await service.getDashboardDue(branchId, { page: 2, limit: 4 });

            expect(result.data.map((client) => client.id)).toEqual([6]);
            expect(result).toMatchObject({ counts, total: 6, totalPages: 2 });
        });

        it("returns the client list row with its due information", async () => {
            listClientsPaginatedUsecase.execute.mockResolvedValue({
                data: fullRecords.filter((client) => client.id === 6),
                recordCompletion: new Map(),
                total: 1,
                page: 1,
                limit: 10,
                totalPages: 1,
            });
            const list = await service.findAllPaginated(branchId, 1, 10);

            const result = await service.getDashboardDue(branchId, { page: 2, limit: 4 });

            const row = result.data.find((client) => client.id === 6);
            expect(row).toMatchObject({
                id: 6,
                name: "Client 6",
                serviceStatus: "active",
                badges: expect.any(Array),
            });
            expect(row).toEqual({
                ...list.data[0],
                due: { group: "ending", date: "2026-12-07", businessDaysLeft: 3 },
            });
        });

        it("uses branch holidays when selecting and counting business days", async () => {
            jest.mocked(holidayCalendar.forBranch).mockResolvedValue(branchCalendar2026(["2026-12-03"]));

            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId);
            expect(result.data.find((client) => client.id === 7)?.due)
                .toEqual({ group: "starting", date: "2026-12-08", businessDaysLeft: 3 });
            expect(result.data.find((client) => client.id === 11)?.due)
                .toEqual({ group: "starting", date: "2026-12-04", businessDaysLeft: 1 });
        });

        it("returns zero counts and zero pages for an empty branch", async () => {
            clientRepository.findDashboardDueCandidates.mockResolvedValue([]);

            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(result).toMatchObject({
                counts: { starting: 0, ending: 0, total: 0 },
                data: [],
                total: 0,
                totalPages: 0,
            });
            expect(clientRepository.findByIds).not.toHaveBeenCalled();
        });

        const mockDueCandidates = (rows: typeof candidates) => {
            clientRepository.findDashboardDueCandidates.mockResolvedValue(rows);
            fullRecords = rows.map((row) => ClientMapper.toDomain({
                ...createClientEntity(),
                ...row,
                name: `Client ${row.id}`,
                branchId,
                copaymentReceivedDate: null,
            }));
        };

        it("returns listed start and end business-day counts for clients with Saturday service", async () => {
            jest.setSystemTime(new Date("2026-12-02T15:30:00.000Z"));
            mockDueCandidates([
                candidate(1, "active", "2026-11-20", "2026-12-07", { saturday: true }),
                candidate(2, "waiting", "2026-12-07", "2026-12-20", { saturday: true }),
            ]);

            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(result.asOf).toBe("2026-12-03");
            expect(result.counts).toEqual({ starting: 1, ending: 1, total: 2 });
            expect(result.data.map(({ id, due }) => ({ id, due }))).toEqual([
                { id: 2, due: { group: "starting", date: "2026-12-07", businessDaysLeft: 2 } },
                { id: 1, due: { group: "ending", date: "2026-12-07", businessDaysLeft: 3 } },
            ]);
        });

        it("excludes a past-start waiting client until booking is confirmed", async () => {
            const unconfirmed = candidate(13, "waiting", "2026-11-20", "2026-12-07", { confirmed: false });
            mockDueCandidates([...candidates, unconfirmed]);

            const withoutConfirmation = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(withoutConfirmation.counts).toEqual(counts);
            expect(withoutConfirmation.data.map(({ id }) => id)).toEqual([9, 10, 11, 12, 4, 6]);

            const confirmed = candidate(13, "waiting", "2026-11-20", "2026-12-07");
            mockDueCandidates([...candidates, confirmed]);

            const withConfirmation = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(withConfirmation.counts).toEqual({ starting: 4, ending: 3, total: 7 });
            expect(withConfirmation.data.find(({ id }) => id === confirmed.id)?.due)
                .toEqual({ group: "ending", date: "2026-12-07", businessDaysLeft: 3 });
        });

        it("selects due starts using the requested branch's calendar", async () => {
            const requestedCalendar = branchCalendar2026(["2026-12-03"]);
            const otherCalendar = branchCalendar2026([]);
            jest.mocked(holidayCalendar.forBranch).mockImplementation(async (requestedBranchId) =>
                requestedBranchId === branchId ? requestedCalendar : otherCalendar,
            );

            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(result.data.find(({ id }) => id === 7)?.due)
                .toEqual({ group: "starting", date: "2026-12-08", businessDaysLeft: 3 });
        });

        it.each([
            { day: "Sunday", serviceDays: { allowSundayService: true }, endDate: "2026-12-07", holidays: [] },
            { day: "holiday", serviceDays: { allowHolidayService: true }, endDate: "2026-12-08", holidays: ["2026-12-03"] },
        ])("counts $day service days when selecting due ends", async ({ serviceDays, endDate, holidays }) => {
            jest.mocked(holidayCalendar.forBranch).mockResolvedValue(branchCalendar2026(holidays));
            const withServiceDay = { ...candidate(13, "active", "2026-11-20", endDate), ...serviceDays };
            const withoutServiceDay = candidate(14, "active", "2026-11-20", endDate);
            mockDueCandidates([withServiceDay, withoutServiceDay]);

            const result = await service.getDashboardDue(branchId, { page: 1, limit: 50 });

            expect(result.counts).toEqual({ starting: 0, ending: 1, total: 1 });
            expect(result.data.map(({ id, due }) => ({ id, due }))).toEqual([
                { id: 14, due: { group: "ending", date: endDate, businessDaysLeft: 3 } },
            ]);
        });
    });

    // ============================================
    // getStats (dashboard counts)
    // ============================================
    describe("getStats month boundaries", () => {
        afterEach(() => {
            jest.useRealTimers();
        });

        // 2026-09-30T16:30:00Z is 2026-10-01 01:30 in Korea; the server runs in UTC, so
        // the runtime's own month would still be September. 2026-10-01T03:00:00Z is the
        // control where both readings already agree.
        it.each([
            ["2026-09-30T16:30:00.000Z"],
            ["2026-10-01T03:00:00.000Z"],
        ])("counts upcoming clients by the Korean month at %s", async (instant) => {
            jest.useFakeTimers().setSystemTime(new Date(instant));
            // Stored start dates are calendar dates held as UTC midnight. All are in the future,
            // so each is "waiting" on the Korean calendar of both instants.
            const waitingStartingOn = (id: number, startDate: string) => ({
                id,
                bookingConfirmedAt: new Date("2026-01-01"),
                serviceStatus: "waiting",
                startDate: new Date(`${startDate}T00:00:00.000Z`),
                endDate: new Date("2027-03-01T00:00:00.000Z"),
            });
            prismaService.client.findMany.mockResolvedValue([
                waitingStartingOn(1, "2026-10-02"),
                waitingStartingOn(2, "2026-10-31"),
                waitingStartingOn(3, "2026-11-01"),
                waitingStartingOn(4, "2026-11-30"),
                waitingStartingOn(5, "2026-12-01"),
            ]);

            const stats = await service.getStats(branchId);

            expect(stats.upcomingThisMonth).toBe(2);
            expect(stats.upcomingNextMonth).toBe(2);
        });
    });

    // The dashboard counts the DERIVED status the client list shows, never the stored column.
    describe("getStats derived service status", () => {
        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(new Date("2026-10-15T03:00:00.000Z"));
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const stored = (id: number, serviceStatus: string | null, startDate: string, endDate: string) => ({
            id,
            serviceStatus,
            bookingConfirmedAt: serviceStatus === "pre_booking" ? null : new Date("2026-01-01"),
            startDate: new Date(`${startDate}T00:00:00.000Z`),
            endDate: new Date(`${endDate}T00:00:00.000Z`),
        });

        it("counts activeClients by the effective status, not the stored one", async () => {
            prismaService.client.findMany.mockResolvedValue([
                stored(1, "waiting", "2026-10-01", "2026-11-20"), // stored lag: running today
                stored(2, "active", "2026-10-01", "2026-11-20"), // running
                stored(3, "active", "2026-09-01", "2026-10-10"), // stored lag: already ended
                stored(4, "active", "2026-10-20", "2026-11-20"), // stored lag: not started yet
                stored(5, "terminated", "2026-10-01", "2026-11-20"), // manual status wins
                stored(6, "replacement_requested", "2026-10-01", "2026-11-20"), // manual status wins
            ]);

            const stats = await service.getStats(branchId);

            expect(stats.activeClients).toBe(2);
        });

        it("counts upcomingThisMonth / upcomingNextMonth by the effective waiting status", async () => {
            prismaService.client.findMany.mockResolvedValue([
                stored(1, "active", "2026-10-20", "2026-11-20"), // stored lag: waiting, starts this month
                stored(2, "waiting", "2026-10-20", "2026-11-20"), // waiting, this month
                stored(3, "waiting", "2026-10-01", "2026-11-20"), // stored lag: already running, not upcoming
                stored(4, "waiting", "2026-11-05", "2026-12-20"), // next month
                stored(5, "pre_booking", "2026-10-20", "2026-11-20"), // manual, not waiting
                stored(6, "terminated", "2026-11-05", "2026-12-20"), // manual, not waiting
            ]);

            const stats = await service.getStats(branchId);

            expect(stats.upcomingThisMonth).toBe(2);
            expect(stats.upcomingNextMonth).toBe(1);
        });

        it("no longer asks the database for stored-status counts", async () => {
            prismaService.client.findMany.mockResolvedValue([]);

            await service.getStats(branchId);

            expect(prismaService.client.count).not.toHaveBeenCalled();
        });
    });

    // A client whose dates fall outside the holiday calendar's supported range must not fail
    // the whole request: it is skipped from the business-day-based counts and logged by id.
    describe("calendar range guard", () => {
        const OUT_OF_RANGE = {
            startDate: new Date("2030-03-04T00:00:00.000Z"),
            endDate: new Date("2030-03-19T00:00:00.000Z"),
        };
        let warn: jest.SpyInstance;

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
            warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        });

        afterEach(() => {
            warn.mockRestore();
            jest.useRealTimers();
        });

        const loggedText = () => warn.mock.calls.map(([message]) => String(message)).join("\n");

        it("getStats skips the out-of-range client from contractsNotSent and logs its id only", async () => {
            prismaService.client.findMany.mockResolvedValue([
                { id: 1, serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2026-03-20T00:00:00.000Z"), endDate: new Date("2026-04-04T00:00:00.000Z"), name: "Kim Minji" },
                { id: 77, serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), ...OUT_OF_RANGE, name: "Park Soyoung" },
            ]);

            const stats = await service.getStats(branchId);

            expect(stats.contractsNotSent).toBe(1);
            expect(loggedText()).toContain("client 77");
            expect(loggedText()).not.toContain("Park");
        });

        it("getStats skips a client whose contract end date is out of range from the review count", async () => {
            prismaService.client.findMany.mockResolvedValue([{ id: 5 }]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([{
                clientId: 5,
                documentId: "doc-5",
                statusType: "070",
                stepType: "06",
                stepName: "제공기관 확인",
                detailPayload: { fields: [{ id: "contract_end_date", value: "2030-03-19" }] },
                permanentPurgeRequestedAt: null,
                documentKind: "contract",
                serviceRecordCaseId: null,
                templateId: null,
            }]);

            await expect(service.getStats(branchId)).resolves.toEqual(expect.objectContaining({
                contractsPendingSignature: expect.any(Number),
            }));
        });

        it("getActionRequiredAlerts keeps serving the other clients", async () => {
            prismaService.client.findMany.mockResolvedValue([
                { id: 1, name: "A", createdAt: null, serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2026-03-20T00:00:00.000Z"), endDate: new Date("2026-04-04T00:00:00.000Z") },
                { id: 77, name: "B", createdAt: null, serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), ...OUT_OF_RANGE },
            ]);

            const alerts = await service.getActionRequiredAlerts(branchId);

            expect(alerts.map((alert) => alert.id)).toEqual([1]);
            expect(loggedText()).toContain("client 77");
        });

        it("the client list still renders when one client's dates are out of range", async () => {
            const outOfRange = createClientEntity();
            outOfRange.startDate = OUT_OF_RANGE.startDate;
            outOfRange.endDate = OUT_OF_RANGE.endDate;
            outOfRange.serviceStatus = "waiting";
            listClientsUsecase.execute.mockResolvedValue([outOfRange]);

            const [client] = await service.findAll(branchId);

            expect(client?.badges.some((badge) => badge.key === "contract_required")).toBe(false);
            expect(client?.actionRequired).toBeNull();
        });
    });

    // /clients/filtered, the AI chat and the PWA digest all read the repository's lists, so the
    // filters must hand the repository the branch calendar and stop passing the old eDocId pin.
    describe("findByFilter", () => {
        it("no-contract delegates to the dashboard rule with the branch calendar", async () => {
            const result = await service.findByFilter(branchId, "no-contract");

            expect(result).toEqual([]);
            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId);
            expect(clientRepository.findWithoutContractSentStartingWithinDays).toHaveBeenCalledWith(
                branchId,
                await (holidayCalendar.forBranch as jest.Mock).mock.results[0]!.value,
            );
        });

        it("incomplete-contracts reads the 7-day window through the repository", async () => {
            await service.findByFilter(branchId, "incomplete-contracts");

            expect(clientRepository.findWithIncompleteContractsStartingWithinDays).toHaveBeenCalledWith(branchId, 7);
        });
    });

    // The list the filter returns must be exactly the clients the dashboard counts in
    // contractsNotSent. Both read the same rows through the same rule.
    describe("no-contract list equals getStats().contractsNotSent", () => {
        const NOW = new Date("2026-03-17T09:00:00.000Z");
        const contractDoc = (clientId: number, statusType: string) => ({
            clientId,
            documentId: `doc-${clientId}`,
            statusType,
            stepType: "02",
            stepName: "이용자 서명",
            detailPayload: null,
            permanentPurgeRequestedAt: null,
            documentKind: "contract",
            serviceRecordCaseId: null,
            templateId: null,
        });
        const row = (id: number, overrides: Record<string, unknown> = {}) => ({
            id,
            name: `Client ${id}`,
            branchId,
            address: null,
            phone: null,
            type: null,
            duration: null,
            fullPrice: null,
            grant: null,
            actualPrice: null,
            careCenter: false,
            voucherClient: false,
            birthday: null,
            dueDate: null,
            birthDate: null,
            breastPump: false,
            areaId: null,
            createdAt: null,
            eDocId: null,
            serviceStatus: "waiting",
            startDate: new Date("2026-03-20T00:00:00.000Z"),
            endDate: new Date("2026-04-04T00:00:00.000Z"),
            bookingConfirmedAt: new Date("2026-01-01"),
            ...overrides,
        });

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(NOW);
            clearSchemaCapabilityCache();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it("agrees on a fixture covering 040/045/041, stale pins, dead contracts and status drift", async () => {
            const fixtureClients = [
                row(1, { eDocId: "doc-1" }), // 080 expired but still pinned: needs a contract
                row(2, { eDocId: null }), // 060 live, linked only by clientId: not counted
                row(3), // nothing at all: counted
                row(4), // 040 revoke requested, eDocId null: NOT counted
                row(5), // 045: NOT counted
                row(6), // 041 refused revoke: NOT counted
                row(7), // 042 revoked: counted
                row(8, { startDate: new Date("2026-03-30T00:00:00.000Z") }), // outside the send window
                row(9, { serviceStatus: "active" }), // stored active, effectively waiting: counted
                row(10, { startDate: new Date("2026-02-01T00:00:00.000Z"), endDate: new Date("2026-03-01T00:00:00.000Z") }), // ended
                row(11, { serviceStatus: "terminated" }),
                row(12, { startDate: new Date("2030-03-04T00:00:00.000Z"), endDate: new Date("2030-03-19T00:00:00.000Z") }), // out of calendar range
            ];
            const docs = [
                contractDoc(1, "080"),
                contractDoc(2, "060"),
                contractDoc(4, "040"),
                contractDoc(5, "045"),
                contractDoc(6, "041"),
                contractDoc(7, "042"),
            ];
            seedFixture(fixtureClients, docs);
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

            try {
                const stats = await service.getStats(branchId);
                const listed = await service.findByFilter(branchId, "no-contract");

                expect(stats.contractsNotSent).toBe(4);
                expect(listed.map((client) => client.id).sort((a, b) => a - b)).toEqual([1, 3, 7, 9]);
                expect(listed).toHaveLength(stats.contractsNotSent);
            } finally {
                warn.mockRestore();
            }
        });

        // Backs `service` with a real repository over the same fake database the stats read.
        // The fake EVALUATES the complete where clause of every query, so the repository's
        // database predicate is part of what the parity test exercises.
        function seedFixture(clients: ReturnType<typeof row>[], docs: ReturnType<typeof contractDoc>[]) {
            prismaService.client.findMany.mockImplementation(findManyFrom(clients));
            prismaService.eformsign_doc.findMany.mockImplementation(findManyFrom(docs));
            const repositoryPrisma = {
                client: { findMany: jest.fn(findManyFrom(clients)) },
                eformsign_doc: { findMany: jest.fn(findManyFrom(docs)) },
                service_record_case: prismaService.service_record_case,
                $queryRawUnsafe: jest.fn().mockResolvedValue([{ exists: true }]),
            };
            const realRepository = new SbClientRepository(repositoryPrisma as unknown as PrismaService);
            clientRepository.findWithoutContractSentStartingWithinDays.mockImplementation(
                (...args) => realRepository.findWithoutContractSentStartingWithinDays(...args),
            );
        }

        // At year end the repository's 7-business-day lookahead runs past the supported
        // holiday years. The dashboard still counts the client, so the filter must too.
        describe("at year end, when the lookahead is outside the supported holiday years", () => {
            beforeEach(() => {
                jest.setSystemTime(new Date("2027-12-30T03:00:00.000Z"));
            });

            it("lists the client the dashboard counts", async () => {
                const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
                try {
                    seedFixture(
                        [
                            row(1, { serviceStatus: "active", startDate: new Date("2027-12-20T00:00:00.000Z"), endDate: new Date("2027-12-31T00:00:00.000Z") }),
                            row(2, { serviceStatus: "active", startDate: new Date("2027-12-20T00:00:00.000Z"), endDate: new Date("2027-12-31T00:00:00.000Z") }),
                            row(3, { startDate: new Date("2028-01-05T00:00:00.000Z"), endDate: new Date("2028-02-05T00:00:00.000Z") }),
                        ],
                        [contractDoc(2, "060")],
                    );

                    const stats = await service.getStats(branchId);
                    const listed = await service.findByFilter(branchId, "no-contract");

                    expect(stats.contractsNotSent).toBe(1);
                    expect(listed.map((client) => client.id)).toEqual([1]);
                } finally {
                    warn.mockRestore();
                }
            });

            it("still serves the action-required feed instead of failing on the lookahead", async () => {
                const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
                try {
                    prismaService.client.findMany.mockResolvedValue([
                        { id: 1, name: "A", createdAt: null, serviceStatus: "active", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2027-12-20T00:00:00.000Z"), endDate: new Date("2027-12-31T00:00:00.000Z") },
                    ]);

                    const alerts = await service.getActionRequiredAlerts(branchId);

                    expect(alerts.map((alert) => alert.id)).toEqual([1]);
                    expect(prismaService.client.findMany.mock.calls.at(-1)![0].where.OR[1].startDate).toEqual({ not: null });
                } finally {
                    warn.mockRestore();
                }
            });
        });
    });

    // The contract_status badge is the backend twin of the shared fallback's
    // `legacyClientBadges`: both apps must show the same badges with or without `badges`.
    describe("contract_status badge (철회 요청됨)", () => {
        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(new Date("2026-07-13T00:00:00.000Z"));
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const activeClient = () => {
            const client = createClientEntity();
            client.serviceStatus = "active";
            client.startDate = new Date("2026-07-01T00:00:00.000Z");
            client.endDate = new Date("2026-08-31T00:00:00.000Z");
            return client;
        };
        const keys = (client: { badges: Array<{ key: string }> } | undefined) =>
            client?.badges.map((badge) => badge.key);

        it.each(["040", "045"])("emits the warning badge from the backend list for a current %s contract", async (statusType) => {
            listClientsUsecase.execute.mockResolvedValue([activeClient()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, documentId: "d", statusType, stepType: "02", stepName: "x" },
            ]);

            const [client] = await service.findAll(branchId);

            expect(client?.badges).toEqual([
                { key: "contract_status", status: "review", label: "철회 요청됨", tone: "warning", priority: 15 },
                expect.objectContaining({ key: "service_status", label: "진행중" }),
            ]);
        });

        it.each(["060", "063", "064", "050", "041"])("does not emit it for a current %s contract", async (statusType) => {
            listClientsUsecase.execute.mockResolvedValue([activeClient()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, documentId: "d", statusType, stepType: "02", stepName: "x" },
            ]);

            const [client] = await service.findAll(branchId);

            expect(keys(client)).not.toContain("contract_status");
        });

        it("matches the shared fallback badge for badge, order and content", async () => {
            const clientEntity = activeClient();
            clientEntity.breastPump = true;
            listClientsUsecase.execute.mockResolvedValue([clientEntity]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                { clientId: 1, documentId: "d", statusType: "040", stepType: "02", stepName: "x" },
            ]);

            const [client] = await service.findAll(branchId);
            const fallback = legacyClientBadges({
                serviceStatus: client?.serviceStatus,
                documentStatus: client?.documentStatus,
                breastPump: true,
            });

            const fallbackStatus = fallback.find((badge) => badge.key === "contract_status");
            const backendStatus = client?.badges.find((badge) => badge.key === "contract_status");
            expect(backendStatus).toEqual(fallbackStatus);
            // contract_status sits right after contract_required and before everything else.
            expect(fallback.map((badge) => badge.key).indexOf("contract_status")).toBe(0);
            expect(client?.badges[0]?.key).toBe("contract_status");
            // Still never "계약서 필요" for a live 040/045 contract.
            expect(keys(client)).not.toContain("contract_required");
        });
    });

    describe("contract_info_mismatch badge (정보 불일치)", () => {
        const completedContract = { clientId: 1, documentId: "doc-1", statusType: "003", stepType: null, stepName: null };
        const withClientNotes = (notes: Array<{ clientId: number; contractDocumentId: string }>) => {
            const clientNote = {
                findFirst: jest.fn().mockResolvedValue(null),
                findMany: jest.fn().mockResolvedValue(notes),
                create: jest.fn().mockResolvedValue(undefined),
                update: jest.fn().mockResolvedValue(undefined),
            };
            (prismaService as unknown as { client_note: typeof clientNote }).client_note = clientNote;
            return clientNote;
        };
        const keys = (client: { badges: Array<{ key: string }> } | undefined) =>
            client?.badges.map((badge) => badge.key);

        it("leads the list badges when an open note is about the current completed contract", async () => {
            const noteService = createServiceWith({ clientNoteService: new ClientNoteService() });
            withClientNotes([{ clientId: 1, contractDocumentId: "doc-1" }]);
            listClientsUsecase.execute.mockResolvedValue([createClientEntity()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);

            const [client] = await noteService.findAll(branchId);

            expect(client?.badges[0]).toEqual({
                key: "contract_info_mismatch",
                status: "review",
                label: "정보 불일치",
                tone: "warning",
                priority: 5,
            });
        });

        it("drops the badge once a newer contract replaces the one the note was about", async () => {
            const noteService = createServiceWith({ clientNoteService: new ClientNoteService() });
            withClientNotes([{ clientId: 1, contractDocumentId: "doc-old" }]);
            listClientsUsecase.execute.mockResolvedValue([createClientEntity()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);

            const [client] = await noteService.findAll(branchId);

            expect(keys(client)).not.toContain("contract_info_mismatch");
        });

        it("shows no badge without the note service", async () => {
            withClientNotes([{ clientId: 1, contractDocumentId: "doc-1" }]);
            listClientsUsecase.execute.mockResolvedValue([createClientEntity()]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);

            const [client] = await service.findAll(branchId);

            expect(keys(client)).not.toContain("contract_info_mismatch");
        });

        it("records the edit on a note when a completed-contract client's address changes", async () => {
            const noteService = createServiceWith({ clientNoteService: new ClientNoteService() });
            const clientNote = withClientNotes([]);
            const existing = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existing);
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);
            prismaService.client.findUnique.mockImplementation(async ({ select }) => {
                // The note reads the saved row back without `id`; the locked reread selects `id`.
                if (select && !("id" in select) && "actualPrice" in select) {
                    return {
                        name: existing.name,
                        phone: existing.phone,
                        address: "QA-새 주소",
                        birthday: existing.birthday,
                        startDate: existing.startDate,
                        endDate: existing.endDate,
                        duration: existing.duration,
                        fullPrice: existing.fullPrice,
                        grant: existing.grant,
                        actualPrice: existing.actualPrice,
                    };
                }
                return Object.keys(select ?? {}).join() === "eDocId" ? { eDocId: null } : null;
            });

            await noteService.update(branchId, 1, { address: "QA-새 주소" });

            expect(clientNote.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    branchId,
                    clientId: 1,
                    kind: "contract_info_mismatch",
                    status: "open",
                    contractDocumentId: "doc-1",
                    changes: [{ field: "address", contractValue: "Test Address", clientValue: "QA-새 주소" }],
                }),
            });
        });
        it("applies system completion after the contract mismatch snapshot", async () => {
            const noteService = createServiceWith({ clientNoteService: new ClientNoteService() });
            const clientNote = withClientNotes([]);
            const existing = createClientEntity();
            const snapshot = { ...existing, name: "QA-완료" };
            let storedEnd = snapshot.endDate;
            findClientByIdUsecase.execute.mockResolvedValue(existing);
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);
            prismaService.client.findUnique.mockImplementation(async ({ select }) => {
                if (select && !("id" in select) && "actualPrice" in select) {
                    return { ...snapshot, endDate: storedEnd };
                }
                return Object.keys(select ?? {}).join() === "eDocId" ? { eDocId: null } : null;
            });
            serviceRecordLifecycleService.ensureAllForClient.mockImplementationOnce(async (
                _id: number, _tx: unknown, _calendar: unknown, _caseId: unknown, onComplete: () => void,
            ) => {
                onComplete();
                return [];
            });
            const completion = jest.fn(async () => {
                storedEnd = new Date("2026-12-03T00:00:00Z");
                return true;
            });
            Object.assign(serviceRecordLifecycleService, {
                applyCompletionInTransaction: completion,
                dispatchCompletionMessages: jest.fn(),
            });

            await noteService.update(branchId, 1, { name: "QA-완료" });

            expect(completion).toHaveBeenCalledWith(prismaService, { branchId, clientId: 1 });
            const changes = clientNote.create.mock.calls[0]?.[0].data.changes ?? [];
            expect(changes).not.toEqual(expect.arrayContaining([expect.objectContaining({ field: "endDate" })]));
            expect(clientNote.create.mock.invocationCallOrder[0]).toBeLessThan(completion.mock.invocationCallOrder[0]!);
        });

        it("leaves completed-contract information and notes unchanged at the termination press", async () => {
            const noteService = createServiceWith({ clientNoteService: new ClientNoteService() });
            const clientNote = withClientNotes([]);
            const endDate = new Date("2026-11-30");
            arrangeTermination(Object.assign(createClientEntity(), { endDate }));
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);

            const result = await noteService.terminateService(branchId, 1);

            expect(result.endDate).toEqual(endDate);
            expect(clientNote.create).not.toHaveBeenCalled();
            expect(prismaService.eformsign_doc.findMany).not.toHaveBeenCalled();
        });

        it("records no note when a termination runs without the note service", async () => {
            const clientNote = withClientNotes([]);
            arrangeTermination();
            prismaService.eformsign_doc.findMany.mockResolvedValue([completedContract]);

            await service.terminateService(branchId, 1);

            expect(clientNote.create).not.toHaveBeenCalled();
        });
    });

    // The digest, filters and badge share `isActiveContractSignal`; the list/documentStatus path
    // keeps its own mapping. They must agree for every status code.
    describe("active-contract rule parity", () => {
        it("isActiveContractSignal matches ACTIVE_DOCUMENT_STATUSES over every 3-digit status code", () => {
            const mapStatus = (code: string) =>
                (service as unknown as { mapStatusTypeToDocumentStatus(code: string): string | null })
                    .mapStatusTypeToDocumentStatus(code);
            const activeStatuses = new Set(["created", "requested", "revoke_requested", "opened", "completed"]);

            for (let n = 0; n < 1000; n++) {
                const code = String(n).padStart(3, "0");
                expect({ code, active: isActiveContractSignal({ statusType: code, permanentPurgeRequestedAt: null }) })
                    .toEqual({ code, active: activeStatuses.has(mapStatus(code) ?? "") });
            }
        });
    });

    describe("findById", () => {
        it.each([
            [undefined, { originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null }],
            [{
                originalDuration: 20, originalFullPrice: "1,000,000원", originalGrant: "", originalActualPrice: "1,000,000",
            }, {
                originalDuration: 20, originalFullPrice: "1000000", originalGrant: null, originalActualPrice: "1000000",
            }],
        ])("returns the original fields in the client detail response (%j)", async (originals, expected) => {
            const row = { ...createClientEntity(), copaymentReceivedDate: null, ...originals };
            findClientByIdUsecase.execute.mockResolvedValue(ClientMapper.toDomain(row));

            await expect(service.findById(branchId, 1)).resolves.toMatchObject(expected);
        });

        it("should delegate to findClientByIdUsecase and attach employee info", async () => {
            // Arrange
            const mockClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(mockClient);

            // Act
            const result = await service.findById(branchId, 1);

            // Assert
            expect(findClientByIdUsecase.execute).toHaveBeenCalledWith(branchId, 1);
            expect(result?.servicePeriodMismatch).toBe(false);
            expect(result).toMatchObject({
                id: 1,
                name: "Test Client",
                primaryEmployee: null,
                secondaryEmployee: null,
                hasSigned: false,
            });
        });

        it("should include employee phone numbers from active schedule", async () => {
            // Arrange
            const mockClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(mockClient);
            prismaService.employee_schedule.findMany.mockResolvedValue([
                {
                    clientId: 1,
                    primaryEmployee: {
                        id: 55,
                        name: "지원자 1",
                        phone: "010-0000-1111",
                    },
                    secondaryEmployee: {
                        id: 66,
                        name: "지원자 2",
                        phone: "010-0000-2222",
                    },
                },
            ]);

            // Act
            const result = await service.findById(branchId, 1);

            // Assert
            expect(result).toMatchObject({
                primaryEmployee: {
                    id: 55,
                    name: "지원자 1",
                    phone: "010-0000-1111",
                },
                secondaryEmployee: {
                    id: 66,
                    name: "지원자 2",
                    phone: "010-0000-2222",
                },
            });
        });
    });

    // ============================================
    // delete
    // ============================================
    describe("delete", () => {
        it("should only run legacy pending-job cleanup after a successful guarded delete", async () => {
            // Arrange
            deleteClientUsecase.execute.mockResolvedValue("deleted");

            // Act
            await service.delete(branchId, 1);

            // Assert
            expect(triggerService.cancelPendingJobsForClientDeletion).toHaveBeenCalledWith(branchId, 1);
            expect(deleteClientUsecase.execute).toHaveBeenCalledWith(branchId, 1);
            expect(
                triggerService.cancelPendingJobsForClientDeletion.mock.invocationCallOrder[0],
            ).toBeGreaterThan(deleteClientUsecase.execute.mock.invocationCallOrder[0] ?? 0);
        });

        it("revokes no service-record link when the client was hard deleted", async () => {
            deleteClientUsecase.execute.mockResolvedValue("deleted");

            await service.delete(branchId, 1);

            expect(prismaService.employee_schedule.findMany).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
        });

        it("revokes the service-record links of every open assignment after a tombstone", async () => {
            deleteClientUsecase.execute.mockResolvedValue("tombstoned");
            prismaService.employee_schedule.findMany.mockResolvedValue([{ id: 10 }, { id: 11 }]);

            await service.delete(branchId, 1);

            expect(prismaService.employee_schedule.findMany).toHaveBeenCalledWith({
                where: { clientId: 1, branchId, replaced: false },
                select: { id: true },
            });
            expect(serviceRecordLinkService.revoke.mock.calls).toEqual([[10], [11]]);
            expect(
                serviceRecordLinkService.revoke.mock.invocationCallOrder[0],
            ).toBeGreaterThan(deleteClientUsecase.execute.mock.invocationCallOrder[0] ?? 0);
            expect(triggerService.cancelPendingJobsForClientDeletion).toHaveBeenCalledWith(branchId, 1);
        });

        it("keeps a failed link revoke from failing the delete", async () => {
            deleteClientUsecase.execute.mockResolvedValue("tombstoned");
            prismaService.employee_schedule.findMany.mockResolvedValue([{ id: 10 }]);
            serviceRecordLinkService.revoke.mockRejectedValueOnce(new Error("link store down"));

            await expect(service.delete(branchId, 1)).resolves.toBeUndefined();
        });

        it("must not cancel pending jobs when the guarded delete is rejected", async () => {
            const blocked = new Error("CLIENT_RETENTION_BLOCKED");
            deleteClientUsecase.execute.mockRejectedValue(blocked);

            await expect(service.delete(branchId, 1)).rejects.toBe(blocked);

            expect(triggerService.cancelPendingJobsForClientDeletion).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // The branch calendar is a saved computation, read ONCE and before the
    // owning transaction opens (a second pooled connection held while client
    // rows are locked starves the direct route's five-connection pool).
    // ============================================
    describe("branch calendar read before the owning transaction", () => {
        const createParams = {
            name: "New Client",
            address: "123 Main St",
            phone: "010-1234-5678",
            startDate: "2026-08-26",
            endDate: "2026-09-14",
            careCenter: false,
            voucherClient: true,
            breastPump: false,
            reuseExistingClient: true,
        };

        function loadedBeforeTransaction() {
            const forBranchOrder = (holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!;
            const transactionOrder = (prismaService.$transaction as jest.Mock).mock.invocationCallOrder[0]!;
            expect(forBranchOrder).toBeLessThan(transactionOrder);
        }

        it("create without an employee reads the calendar once and passes it to the usecase and the lifecycle", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const mockClient = createClientEntity();
            createClientUsecase.execute.mockResolvedValue(mockClient);

            await service.create(branchId, createParams);

            expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
            loadedBeforeTransaction();
            expect(createClientUsecase.execute).toHaveBeenCalledWith(
                branchId, expect.anything(), expect.anything(), calendar,
            );
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                mockClient.id, expect.anything(), calendar,
            );
        });

        it("create with an employee reads the calendar once and passes it to the usecase and the lifecycle", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const mockClient = createClientEntity();
            createClientUsecase.executeWithInitialSchedule.mockResolvedValue({ client: mockClient, scheduleId: 10 });

            await service.create(branchId, { ...createParams, primaryEmployeeId: 5 });

            expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
            loadedBeforeTransaction();
            expect(createClientUsecase.executeWithInitialSchedule).toHaveBeenCalledWith(
                branchId, expect.anything(), expect.anything(), expect.anything(), calendar, [],
            );
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                mockClient.id, expect.anything(), calendar,
            );
        });

        it("reusing a client with an assignment hands the pre-transaction calendar to the lifecycle repair", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const existingClient = createClientEntity();
            clientRepository.findByPhone.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue(null);
            prismaService.employee_schedule.create.mockResolvedValue({ id: 33, clientId: existingClient.id });

            await service.create(branchId, { ...createParams, primaryEmployeeId: 5 });

            expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
            loadedBeforeTransaction();
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(
                existingClient.id, expect.anything(), calendar,
            );
        });

        it("requestReplacement resolves the lifecycle calendar before the transaction and hands it to the repair", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            serviceRecordLifecycleService.resolveCalendarBeforeTransaction.mockResolvedValue(calendar);
            findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
            prismaService.employee_schedule.findFirst.mockResolvedValue(null);
            prismaService.employee_schedule.create.mockResolvedValue({ id: 90, clientId: 1 });

            await service.requestReplacement(branchId, 1, 7);

            expect(serviceRecordLifecycleService.resolveCalendarBeforeTransaction).toHaveBeenCalledWith(1);
            expect(serviceRecordLifecycleService.resolveCalendarBeforeTransaction.mock.invocationCallOrder[0]!)
                .toBeLessThan((prismaService.$transaction as jest.Mock).mock.invocationCallOrder[0]!);
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(1, expect.anything(), calendar);
        });

        it("terminateService reads no calendar and calls no full-entity update", async () => {
            arrangeTermination();

            await service.terminateService(branchId, 1, "Client requested");

            expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
            expect(updateClientUsecase.execute).not.toHaveBeenCalled();
        });

        it("completeReplacement loads the calendar before the transaction and passes it to the update and the lifecycle", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const mockClient = Object.assign(createClientEntity(), { serviceStatus: "replacement_requested" });
            findClientByIdUsecase.execute.mockResolvedValue(mockClient);
            updateClientUsecase.execute.mockResolvedValue(mockClient);
            clientRepository.findByIdForUpdate.mockResolvedValue(mockClient);

            await service.completeReplacement(branchId, 1);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
            loadedBeforeTransaction();
            expect(updateClientUsecase.execute).toHaveBeenCalledWith(
                branchId, 1, expect.anything(), expect.anything(), calendar,
            );
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledWith(1, expect.anything(), calendar);
        });
    });

    describe("copaymentReceivedDate writes", () => {
        const receiptDate = "2026-12-08";
        const storedDate = "2026-12-07";
        const utcMidnight = new Date("2026-12-08T00:00:00Z");
        const storedMidnight = new Date("2026-12-07T00:00:00Z");
        const createParams = {
            name: "Copayment client", careCenter: false, voucherClient: false, breastPump: false,
        };

        const clientWithStoredDate = () => Object.assign(createClientEntity(), { copaymentReceivedDate: storedDate });

        it.each([
            ["a date", { copaymentReceivedDate: receiptDate }, utcMidnight, receiptDate],
            ["an omitted date", {}, null, null],
            ["a null date", { copaymentReceivedDate: null }, null, null],
        ] as const)("stores and returns %s on create", async (_label, input, dbDate, responseDate) => {
            const createRow = jest.fn(async ({ data }: Prisma.clientCreateArgs) => ({ ...data, id: 1 }));
            const db = Object.assign(prismaService, {
                client: { ...prismaService.client, create: createRow },
                $queryRawUnsafe: jest.fn().mockResolvedValue([{ exists: true }]),
            });
            const repository = new SbClientRepository(db as unknown as PrismaService);
            const create = new CreateClientUsecase(repository, holidayCalendar);
            createClientUsecase.execute.mockImplementation(create.execute.bind(create));

            try {
                const result = await service.create(branchId, { ...createParams, ...input });

                expect(createRow).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ copaymentReceivedDate: dbDate }),
                    select: expect.objectContaining({ copaymentReceivedDate: true }),
                }));
                expect(result.copaymentReceivedDate).toBe(responseDate);
            } finally {
                clearSchemaCapabilityCache();
            }
        });

        it("ignores the requested copayment date when reusing a client", async () => {
            const client = clientWithStoredDate();
            clientRepository.findByPhone.mockResolvedValue(client);

            const result = await service.create(branchId, {
                ...createParams, phone: client.phone, reuseExistingClient: true, copaymentReceivedDate: receiptDate,
            });

            expect(result.copaymentReceivedDate).toBe(storedDate);
            expect(createClientUsecase.execute).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        it("writes only the requested date at UTC midnight and returns it", async () => {
            const client = Object.assign(clientWithStoredDate(), { duration: null });
            const persisted = Object.assign(createClientEntity(), { copaymentReceivedDate: receiptDate });
            findClientByIdUsecase.execute.mockResolvedValueOnce(client).mockResolvedValueOnce(persisted);

            const result = await service.update(branchId, client.id, { copaymentReceivedDate: receiptDate });

            expect(prismaService.client.updateMany.mock.calls).toEqual([[{
                where: { id: client.id, branchId }, data: { copaymentReceivedDate: utcMidnight },
            }]]);
            expect(result.copaymentReceivedDate).toBe(receiptDate);
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).not.toHaveBeenCalled();
        });

        it("clears the copayment date when PATCH carries null", async () => {
            const client = clientWithStoredDate();
            findClientByIdUsecase.execute.mockResolvedValue(client);

            await service.update(branchId, client.id, { copaymentReceivedDate: null });

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId }, data: { copaymentReceivedDate: null },
            });
        });

        it("writes a supplied copayment date alongside an ordinary address edit", async () => {
            const client = clientWithStoredDate();
            findClientByIdUsecase.execute.mockResolvedValue(client);

            await service.update(branchId, client.id, { address: "New address", copaymentReceivedDate: receiptDate });

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId },
                data: expect.objectContaining({ address: "New address", copaymentReceivedDate: utcMidnight }),
            });
        });

        it("leaves the stored copayment date untouched on an address-only PATCH", async () => {
            const client = clientWithStoredDate();
            findClientByIdUsecase.execute.mockResolvedValue(client);

            await service.update(branchId, client.id, { address: "New address" });

            const [{ data }] = prismaService.client.updateMany.mock.calls[0]!;
            expect(data.address).toBe("New address");
            expect(data.copaymentReceivedDate).toBeUndefined();
        });

        it("accepts a copayment-date-only PATCH after a session cut", async () => {
            const client = Object.assign(clientWithStoredDate(), { originalDuration: 20, serviceStatus: "terminated" });
            findClientByIdUsecase.execute.mockResolvedValue(client);

            await service.update(branchId, client.id, {
                copaymentReceivedDate: receiptDate, actorUserId: "staff", requireEndDateDecision: true,
            });

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId }, data: { copaymentReceivedDate: utcMidnight },
            });
        });

        it("treats a copayment date as another edit on a confirmed termination", async () => {
            const client = Object.assign(clientWithStoredDate(), { serviceStatus: "active" });
            findClientByIdUsecase.execute.mockResolvedValue(client);

            await expect(service.update(branchId, client.id, {
                serviceStatus: "terminated", confirmTermination: true, copaymentReceivedDate: null,
            })).rejects.toMatchObject({ status: 409, response: { reason: "termination_with_other_edits" } });
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        const arrangeStaleAllocation = () => {
            const client = Object.assign(clientWithStoredDate(), { type: "A가2형" });
            const babyId = "11111111-1111-4111-8111-111111111111";
            const providers = [{ slot: 0 as const, employeeId: 7 }];
            const schedule = {
                id: 21, primaryEmployeeId: 7, secondaryEmployeeId: null,
                recordTeamSlots: [{ id: "slot", ...providers[0], legacyBackfilled: false }],
                recordBabyAssignments: [{ id: "assignment", babyId, teamSlotId: "slot" }],
            };
            const lockedRow = { ...client, branchId, copaymentReceivedDate: storedMidnight };
            findClientByIdUsecase.execute.mockResolvedValue(client);
            prismaService.client.findUnique.mockImplementation(async ({ select }) => Object.fromEntries(
                Object.entries(lockedRow).filter(([field]) => select[field]),
            ));
            prismaService.client.findMany.mockResolvedValue([{
                ...lockedRow, fetalConfirmation: "CONFIRMED", fetalType: "SINGLETON",
                babies: [{ id: babyId, ordinal: 1, active: true }], employeeSchedules: [schedule],
            }]);
            prismaService.employee_schedule.findFirst.mockResolvedValue(schedule);
            Object.assign(prismaService, {
                client_baby: {}, voucher_price_info: { findMany: jest.fn().mockResolvedValue([{ type: client.type }]) },
            });
            return {
                client,
                allocation: {
                    fetalType: "SINGLETON" as const, babyCount: 1, providers,
                    babyAssignments: [{ babyId, providerSlot: 0 as const }], voucherIssuanceYear: 2026,
                    expectedAllocationVersion: "stale",
                },
            };
        };

        it("rejects a different copayment date with stale allocation and unchanged providers", async () => {
            const { client, allocation } = arrangeStaleAllocation();

            await expect(service.update(branchId, client.id, { ...allocation, copaymentReceivedDate: receiptDate }))
                .rejects.toMatchObject({
                    status: 409, response: { errors: [expect.objectContaining({ pointer: "/expectedAllocationVersion" })] },
                });
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        it("recognizes the stored copayment date as an identical stale allocation retry", async () => {
            const { client, allocation } = arrangeStaleAllocation();

            const result = await service.update(branchId, client.id, { ...allocation, copaymentReceivedDate: storedDate });

            expect(result.copaymentReceivedDate).toBe(storedDate);
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("booking confirmation writes", () => {
        const confirmation = new Date("2026-01-01");
        const confirmedClient = (): ClientEntity => Object.assign(createClientEntity(), {
            bookingConfirmedAt: confirmation,
            startDate: new Date("2026-11-02"), endDate: new Date("2026-11-13"), duration: 10,
        });
        const realEntityUpdate = (client: ClientEntity) => {
            findClientByIdUsecase.execute.mockResolvedValue(client);
            clientRepository.findById.mockResolvedValue(client);
            clientRepository.findByIdForUpdate.mockResolvedValue(client);
            clientRepository.update.mockImplementation(async (_branch, updated) => {
                expect(ClientMapper.toPrismaUpdate(updated)).not.toHaveProperty("bookingConfirmedAt");
                return updated;
            });
            const realUpdate = new UpdateClientUsecase(clientRepository, holidayCalendar);
            updateClientUsecase.execute.mockImplementation(realUpdate.execute.bind(realUpdate));
            return realUpdate;
        };

        it.each(["add", "change", "remove"])("%s service dates leaves an unconfirmed client in 예약 전 without link scheduling", async (operation) => {
            const client = Object.assign(confirmedClient(), { bookingConfirmedAt: null, serviceStatus: "pre_booking" });
            if (operation === "add") { client.startDate = null; client.endDate = null; }
            findClientByIdUsecase.execute.mockResolvedValue(client);
            prismaService.client.updateMany.mockImplementation(async ({ data }) => {
                if (data.startDate !== undefined) client.startDate = data.startDate as Date | null;
                if (data.endDate !== undefined) client.endDate = data.endDate as Date | null;
                return { count: 1 };
            });
            const result = await service.update(branchId, client.id, operation === "remove"
                ? { endDate: null }
                : { startDate: "2026-11-02", endDate: operation === "change" ? "2026-11-30" : "2026-11-13" });
            expect(result.computeCurrentStatus()).toBe("pre_booking");
            expect(result.bookingConfirmedAt).toBeNull();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        });

        it("service create stores dated waiting input as a confirmed booking in the same create write", async () => {
            clientRepository.create.mockImplementation(async (_branch, client) => client);
            const realCreate = new CreateClientUsecase(clientRepository, holidayCalendar);
            createClientUsecase.execute.mockImplementation(realCreate.execute.bind(realCreate));
            const result = await service.create(branchId, {
                name: "상담 고객", phone: null, careCenter: false, voucherClient: false, breastPump: false,
                startDate: "2026-11-02", endDate: "2026-11-13", serviceStatus: "waiting",
            });
            const row = ClientMapper.toPrismaCreate(result);
            // Date-derived from the real clock: 대기 before the start, 진행/완료 later.
            expect(["waiting", "active", "completed"]).toContain(row.serviceStatus);
            expect(row.bookingConfirmedAt).toBeInstanceOf(Date);
        });

        it("contract auto-registration create stores dated waiting input as unconfirmed 예약 전", async () => {
            clientRepository.create.mockImplementation(async (_branch, client) => client);
            const realCreate = new CreateClientUsecase(clientRepository, holidayCalendar);
            createClientUsecase.execute.mockImplementation(realCreate.execute.bind(realCreate));
            const result = await service.create(branchId, {
                name: "상담 고객", phone: null, careCenter: false, voucherClient: false, breastPump: false,
                startDate: "2026-11-02", endDate: "2026-11-13", serviceStatus: "waiting",
                source: "contract_auto_registration",
            });
            expect(ClientMapper.toPrismaCreate(result)).toMatchObject({ serviceStatus: "pre_booking", bookingConfirmedAt: null });
        });

        it("client.service.update never writes the confirmation column", async () => {
            const client = confirmedClient();
            findClientByIdUsecase.execute.mockResolvedValue(client);
            await service.update(branchId, client.id, { address: "변경 주소" });
            expect(prismaService.client.updateMany).toHaveBeenCalled();
            for (const [args] of prismaService.client.updateMany.mock.calls) {
                expect(args.data).not.toHaveProperty("bookingConfirmedAt");
            }
            expect(client.bookingConfirmedAt).toEqual(confirmation);
        });

        it("UpdateClientUsecase leaves confirmation out of the whole-entity update payload", async () => {
            const client = confirmedClient();
            await realEntityUpdate(client).execute(branchId, client.id, { address: "변경 주소" });
            expect(clientRepository.update).toHaveBeenCalled();
            expect(client.bookingConfirmedAt).toEqual(confirmation);
        });

        it("terminateService leaves booking confirmation unchanged in the status-only write", async () => {
            const client = confirmedClient();
            arrangeTermination(client);

            const result = await service.terminateService(branchId, client.id);

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: client.id, branchId }, data: { serviceStatus: "terminated" },
            });
            expect(clientRepository.update).not.toHaveBeenCalled();
            expect(result.bookingConfirmedAt).toEqual(confirmation);
        });

        it("completeReplacement leaves confirmation out of the whole-entity update payload", async () => {
            const client = confirmedClient();
            client.serviceStatus = "replacement_requested";
            realEntityUpdate(client);
            await service.completeReplacement(branchId, client.id);
            expect(clientRepository.update).toHaveBeenCalled();
            expect(client.bookingConfirmedAt).toEqual(confirmation);
        });
    });
    // ============================================
    // confirmBooking (rule 고객-04)
    // ============================================
    describe("confirmBooking", () => {
        const futureDates = { startDate: new Date("2099-01-05T00:00:00.000Z"), endDate: new Date("2099-01-20T00:00:00.000Z") };
        const unconfirmedRow = (overrides: Partial<ClientEntity> = {}): ClientEntity => Object.assign(createClientEntity(), {
            bookingConfirmedAt: null,
            serviceStatus: "pre_booking",
            ...futureDates,
            ...overrides,
        });
        const confirmedRow = (overrides: Partial<ClientEntity> = {}): ClientEntity =>
            unconfirmedRow({ bookingConfirmedAt: new Date("2026-01-01"), serviceStatus: "waiting", ...overrides });

        let tx: Record<string, unknown> & { client: { updateMany: jest.Mock } };
        let committed: boolean;
        let followUpSawCommit: boolean[];

        /** `locked` is what the FOR UPDATE re-read returns; `after` what the post-commit read returns. */
        const arrange = (locked: ClientEntity | null, after: ClientEntity | null = locked) => {
            committed = false;
            followUpSawCommit = [];
            tx = { ...prismaService, client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
            prismaService.$transaction.mockImplementation(async (callback: (transaction: unknown) => unknown) => {
                const result = await callback(tx);
                committed = true;
                return result;
            });
            findClientByIdUsecase.execute.mockResolvedValue(after ?? unconfirmedRow());
            clientRepository.findByIdForUpdate.mockResolvedValue(locked);
            triggerService.syncClientRulesForClient.mockImplementation(async () => { followUpSawCommit.push(committed); });
            prismaService.employee_schedule.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
                where["terminatedAt"] === null ? [{ id: 7 }] : []);
            serviceRecordLinkService.recheckClientRecovery.mockImplementation(async () => { followUpSawCommit.push(committed); });
        };
        const expectRefusal = async (detail: string) => {
            const error = await service.confirmBooking(branchId, 1).catch((cause: unknown) => cause);
            expect(error).toBeInstanceOf(BadRequestException);
            expect((error as BadRequestException).getResponse()).toMatchObject({
                code: "VALIDATION_FAILED",
                errors: [{ pointer: "/id", code: "INVALID_VALUE", detail, location: "path" }],
            });
            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        };

        it("answers a missing client with not-found before opening a transaction", async () => {
            arrange(null);
            findClientByIdUsecase.execute.mockResolvedValue(null);

            const error = await service.confirmBooking(branchId, 999).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(NotFoundException);
            expect((error as NotFoundException).getResponse()).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
            expect(prismaService.$transaction).not.toHaveBeenCalled();
        });

        it("answers a client missing from the locked re-read with not-found and writes nothing", async () => {
            arrange(null, unconfirmedRow());

            await expect(service.confirmBooking(branchId, 1)).rejects.toBeInstanceOf(NotFoundException);

            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
        });

        it("answers a client deleted before the lock with not-found, not the write-set conflict, and writes nothing", async () => {
            // The real write-set helper finds no client row to lock (the delete committed after the preflight read).
            arrange(null, unconfirmedRow());
            prismaService.$queryRaw.mockResolvedValue([]);

            const error = await service.confirmBooking(branchId, 1).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(NotFoundException);
            expect((error as NotFoundException).getResponse()).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        });

        it("keeps a genuine write-set conflict with the client present as 409 and writes nothing", async () => {
            arrange(unconfirmedRow());
            // The client exists, but a schedule appeared between the snapshot and the lock.
            prismaService.employee_schedule.findMany
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{ id: 7, primaryEmployeeId: null, secondaryEmployeeId: null }]);
            prismaService.$queryRaw.mockResolvedValue([{ id: 1 }]);

            const error = await service.confirmBooking(branchId, 1).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(ConflictException);
            expect((error as ConflictException).getResponse()).toMatchObject({ code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" });
            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        });

        it.each(["terminated", "replacement_requested"])("refuses a client stored as %s", async (stored) => {
            arrange(unconfirmedRow({ serviceStatus: stored }));

            await expectRefusal("종료되었거나 교체 요청 중인 고객은 예약을 확정할 수 없습니다.");
        });

        it("judges the stored terminated / replacement_requested refusal before the already-confirmed check", async () => {
            arrange(confirmedRow({ serviceStatus: "terminated" }));

            await expectRefusal("종료되었거나 교체 요청 중인 고객은 예약을 확정할 수 없습니다.");
        });

        it("judges the already-confirmed check before the missing-dates check", async () => {
            const row = confirmedRow({ startDate: null, endDate: null });
            arrange(row);

            await expect(service.confirmBooking(branchId, 1)).resolves.toBe(row);

            expect(tx.client.updateMany).not.toHaveBeenCalled();
        });

        it.each([
            ["start", { startDate: null }],
            ["end", { endDate: null }],
            ["both", { startDate: null, endDate: null }],
        ])("refuses an unconfirmed client with the %s date missing", async (_which, missing) => {
            arrange(unconfirmedRow(missing));

            await expectRefusal("서비스 시작일과 종료일을 먼저 입력해 주세요.");
        });

        it.each([
            ["a future period", futureDates, "waiting"],
            ["a running period", { startDate: new Date("2000-01-03T00:00:00.000Z"), endDate: new Date("2999-12-31T00:00:00.000Z") }, "active"],
            ["a finished period", { startDate: new Date("2020-01-06T00:00:00.000Z"), endDate: new Date("2020-01-17T00:00:00.000Z") }, "completed"],
        ])("confirms with exactly the confirmation instant and the date-derived status for %s", async (_label, dates, derived) => {
            const calendar = branchCalendar2026([]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            arrange(unconfirmedRow(dates), confirmedRow({ ...dates, serviceStatus: derived }));

            const before = Date.now();
            await service.confirmBooking(branchId, 1);
            const after = Date.now();

            expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId },
                data: { bookingConfirmedAt: expect.any(Date), serviceStatus: derived },
            });
            const [{ data }] = tx.client.updateMany.mock.calls[0] as [{ data: { bookingConfirmedAt: Date } }];
            expect(Object.keys(data).sort()).toEqual(["bookingConfirmedAt", "serviceStatus"]);
            expect(data.bookingConfirmedAt.getTime()).toBeGreaterThanOrEqual(before);
            expect(data.bookingConfirmedAt.getTime()).toBeLessThanOrEqual(after);
            // The direct write is the only writer: it goes through the transaction client, never the root one.
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(clientRepository.findByIdForUpdate).toHaveBeenCalledWith(branchId, 1, tx);
        });

        it("reads the calendar fresh before the transaction and repairs the lifecycle with the same transaction client and calendar", async () => {
            const calendar = branchCalendar2026(["2026-08-26"]);
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            arrange(unconfirmedRow(), confirmedRow());

            await service.confirmBooking(branchId, 1);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan((prismaService.$transaction as jest.Mock).mock.invocationCallOrder[0]!);
            expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalledTimes(1);
            const [clientId, transactionArg, calendarArg] = serviceRecordLifecycleService.ensureAllForClient.mock.calls[0]!;
            expect(clientId).toBe(1);
            expect(transactionArg).toBe(tx);
            expect(calendarArg).toBe(calendar);
            expect(tx.client.updateMany.mock.invocationCallOrder[0]!)
                .toBeLessThan(serviceRecordLifecycleService.ensureAllForClient.mock.invocationCallOrder[0]!);
        });

        it("runs both follow-ups after commit and returns the post-commit client", async () => {
            const confirmed = confirmedRow();
            arrange(unconfirmedRow(), confirmed);

            await expect(service.confirmBooking(branchId, 1)).resolves.toBe(confirmed);

            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(branchId, 1, false);
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).toHaveBeenCalledWith(tx, branchId, 1, expect.anything());
            expect(serviceRecordLinkService.recheckClientRecovery).toHaveBeenCalledWith(branchId, 1);
            expect(followUpSawCommit).toEqual([true, true]);
        });

        it("does not fail the confirm when a post-commit follow-up throws", async () => {
            const confirmed = confirmedRow();
            arrange(unconfirmedRow(), confirmed);
            triggerService.syncClientRulesForClient.mockRejectedValue(new Error("trigger sync down"));
            serviceRecordLinkService.recheckClientRecovery.mockRejectedValue(new Error("sms down"));
            const logError = jest.spyOn((service as unknown as { logger: { error: (message: string) => void } }).logger, "error")
                .mockImplementation(() => undefined);

            await expect(service.confirmBooking(branchId, 1)).resolves.toBe(confirmed);

            expect(logError).toHaveBeenCalledWith(expect.stringContaining("trigger sync down"));
            expect(logError).toHaveBeenCalledWith(expect.stringContaining("sms down"));
        });

        it("rejects the confirm and runs neither follow-up when the lifecycle repair rejects", async () => {
            arrange(unconfirmedRow(), confirmedRow());
            serviceRecordLifecycleService.ensureAllForClient.mockRejectedValue(new Error("lifecycle repair failed"));

            await expect(service.confirmBooking(branchId, 1)).rejects.toThrow("lifecycle repair failed");

            expect(committed).toBe(false);
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        });

        it("answers a zero-row write with not-found and does not repair the lifecycle", async () => {
            arrange(unconfirmedRow(), confirmedRow());
            tx.client.updateMany.mockResolvedValue({ count: 0 });

            await expect(service.confirmBooking(branchId, 1)).rejects.toBeInstanceOf(NotFoundException);

            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });

        it("is idempotent: an already confirmed client is returned with no write and no follow-up", async () => {
            const row = confirmedRow();
            arrange(row);

            await expect(service.confirmBooking(branchId, 1)).resolves.toBe(row);
            await expect(service.confirmBooking(branchId, 1)).resolves.toBe(row);

            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // update: serviceStatus may not change 예약 전 (rule 고객-04)
    // ============================================
    describe("update: a save may not change 예약 전", () => {
        const confirmedAt = new Date("2026-01-01");
        // Pinned clock inside a running period, so a confirmed client's date-derived status is "active".
        const running = { startDate: new Date("2026-11-02T00:00:00.000Z"), endDate: new Date("2026-11-13T00:00:00.000Z") };
        beforeEach(() => { jest.useFakeTimers().setSystemTime(new Date("2026-11-05T03:00:00.000Z")); });
        afterEach(() => { jest.useRealTimers(); });
        const unconfirmedClient = (overrides: Partial<ClientEntity> = {}): ClientEntity => Object.assign(createClientEntity(), {
            bookingConfirmedAt: null,
            serviceStatus: "pre_booking",
            ...running,
            ...overrides,
        });
        const confirmedClient = (overrides: Partial<ClientEntity> = {}): ClientEntity =>
            unconfirmedClient({ bookingConfirmedAt: confirmedAt, serviceStatus: "active", ...overrides });
        const BODY_REFUSAL = "예약 상태는 [예약 확정]으로만 바꿀 수 있습니다.";
        const PRE_BOOKING_REPLACEMENT = "예약 전 고객은 제공인력 교체를 요청할 수 없습니다";

        const lastUpdateData = () => {
            const calls = prismaService.client.updateMany.mock.calls;
            return calls[calls.length - 1]![0].data as Record<string, unknown>;
        };

        it.each([
            ["active", true, "completed"],
            ["terminated", true, "terminated"],
            ["replacement_requested", true, "replacement_requested"],
            ["pre_booking", false, "pre_booking"],
        ])("a date-only edit recomputes %s with confirmation=%s to %s", async (stored, confirmed, expected) => {
            findClientByIdUsecase.execute.mockResolvedValue(unconfirmedClient({
                serviceStatus: stored,
                bookingConfirmedAt: confirmed ? confirmedAt : null,
            }));

            await service.update(branchId, 1, { endDate: "2026-11-04" });

            expect(lastUpdateData()).toMatchObject({
                endDate: new Date("2026-11-04T00:00:00.000Z"),
                serviceStatus: expected,
            });
        });

        it.each([
            ["row 5: unconfirmed -> waiting", () => unconfirmedClient(), "waiting", BODY_REFUSAL],
            ["row 5: unconfirmed -> active", () => unconfirmedClient(), "active", BODY_REFUSAL],
            ["row 5: unconfirmed -> completed", () => unconfirmedClient(), "completed", BODY_REFUSAL],
            ["row 4: unconfirmed -> replacement_requested", () => unconfirmedClient(), "replacement_requested", PRE_BOOKING_REPLACEMENT],
            ["row 8: confirmed with dates -> pre_booking", () => confirmedClient(), "pre_booking", BODY_REFUSAL],
        ])("%s is refused and writes nothing", async (_label, build, supplied, detail) => {
            findClientByIdUsecase.execute.mockResolvedValue(build());

            const error = await service.update(branchId, 1, { address: "변경 주소", serviceStatus: supplied }).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(BadRequestException);
            expect((error as BadRequestException).getResponse()).toMatchObject({
                code: "VALIDATION_FAILED",
                errors: [{ pointer: "/serviceStatus", code: "INVALID_VALUE", detail, location: "body" }],
            });
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
        });

        it("judges the locked row, not the preflight snapshot", async () => {
            // The preflight read says confirmed, but the row under the lock is unconfirmed.
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient());
            prismaService.client.findUnique.mockResolvedValue(unconfirmedClient());

            await expect(service.update(branchId, 1, { serviceStatus: "waiting" }))
                .rejects.toBeInstanceOf(BadRequestException);

            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        it("row 9: a confirmed client's supplied date-derived status is replaced by the derived one", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient({ serviceStatus: "waiting" }));

            await service.update(branchId, 1, { serviceStatus: "completed" });

            expect(lastUpdateData()["serviceStatus"]).toBe("active");
        });

        it("row 2: null on a confirmed stored-terminated client stores the derived status, never NULL", async () => {
            arrangeTermination(confirmedClient({ serviceStatus: "terminated" }));

            await service.update(branchId, 1, { serviceStatus: null });

            expect(lastUpdateData()["serviceStatus"]).toBe("active");
        });

        it("row 2: null on an unconfirmed client stores nothing for the status", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(unconfirmedClient());

            await service.update(branchId, 1, { address: "변경 주소", serviceStatus: null });

            expect(lastUpdateData()).toMatchObject({ address: "변경 주소" });
            expect(lastUpdateData()["serviceStatus"]).toBeUndefined();
        });

        it("row 3: a status equal to the effective one stores nothing for the status", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient({ serviceStatus: "waiting" }));

            await service.update(branchId, 1, { address: "변경 주소", serviceStatus: "active" });

            expect(lastUpdateData()["serviceStatus"]).toBeUndefined();
        });

        it("row 6: a confirmed press is allowed on an unconfirmed client", async () => {
            const { audit } = arrangeTermination(unconfirmedClient());
            const result = await service.update(branchId, 1, { serviceStatus: "terminated", confirmTermination: true });
            expect(lastUpdateData()).toEqual({ serviceStatus: "terminated" });
            expect(result.serviceStatus).toBe("terminated");
            expect(audit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                action: CLIENT_TERMINATION_REQUESTED_ACTION,
            }) });
        });

        it("row 10: replacement_requested is stored as sent", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient());
            await service.update(branchId, 1, { serviceStatus: "replacement_requested" });
            expect(lastUpdateData()["serviceStatus"]).toBe("replacement_requested");
        });

        it("row 7 keeps today's behaviour: pre_booking over a stored terminated unconfirmed client is stored", async () => {
            arrangeTermination(unconfirmedClient({ serviceStatus: "terminated" }));

            await service.update(branchId, 1, { serviceStatus: "pre_booking" });

            expect(lastUpdateData()["serviceStatus"]).toBe("pre_booking");
        });

        it("judges E on the after-save dates: clearing the dates makes pre_booking acceptable, keeping them does not", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient());
            await expect(service.update(branchId, 1, { startDate: null, endDate: null, serviceStatus: "pre_booking" }))
                .resolves.toBeDefined();
            expect(lastUpdateData()).toMatchObject({ startDate: null, endDate: null });
            expect(lastUpdateData()["serviceStatus"]).toBe("pre_booking");

            prismaService.client.updateMany.mockClear();
            findClientByIdUsecase.execute.mockResolvedValue(confirmedClient());
            await expect(service.update(branchId, 1, { serviceStatus: "pre_booking" }))
                .rejects.toBeInstanceOf(BadRequestException);
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });
    });


    // ============================================
    // terminateService
    // ============================================
    describe("terminateService", () => {
        const windowBranchId = "11111111-1111-4111-8111-111111111111";
        const scope = { branchId: windowBranchId, clientId: 1 };
        const now = new Date("2026-12-10T06:00:00.000Z");
        const actor = { userId: "22222222-2222-4222-8222-222222222222" };
        const markerClient = () => Object.assign(createClientEntity(), {
            startDate: new Date("2026-12-01"), endDate: new Date("2026-12-14"),
            duration: 10, fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
        });
        const windowEmployee = { branchId: windowBranchId, deletedAt: null, phone: "010-0000-0000" };
        const unboundCase = { id: "case-1", babyId: null, finalizedAt: null };
        const schedule = {
            id: 42, primaryEmployeeId: 12, secondaryEmployeeId: null, replaced: false, terminatedAt: null,
            recordTeamSlots: [], recordBabyAssignments: [], primaryEmployee: windowEmployee,
        };
        const earlierStamp = new Date("2026-12-09T06:00:00.000Z");

        const expectStatusOnlyWrite = () => {
            expect(prismaService.client.updateMany.mock.calls).toEqual([[
                { where: { id: 1, branchId }, data: { serviceStatus: "terminated" } },
            ]]);
            expect(prismaService.client.update).not.toHaveBeenCalled();
            expect(clientRepository.update).not.toHaveBeenCalled();
            expect(updateClientUsecase.execute).not.toHaveBeenCalled();
        };

        afterEach(() => jest.useRealTimers());

        it("W5 refuses a newly terminating update without explicit confirmation", async () => {
            const { audit } = arrangeTermination(markerClient());

            await expect(service.update(branchId, 1, { serviceStatus: "terminated" })).rejects.toMatchObject({
                status: 409,
                response: { code: "REQUEST_CONFLICT", reason: "termination_requires_confirmation" },
            });
            expect(prismaService.$transaction).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(audit.create).not.toHaveBeenCalled();
        });

        it.each([
            ["name", { name: "Edited" }],
            ["explicit end-date clear", { endDate: null }],
            ["primary employee", { primaryEmployeeId: 12 }],
        ])("W5 refuses a confirmed press with a %s edit", async (_label, edits) => {
            const { audit } = arrangeTermination(markerClient());

            await expect(service.update(branchId, 1, {
                ...edits, serviceStatus: "terminated", confirmTermination: true,
            })).rejects.toMatchObject({
                status: 409,
                response: { code: "REQUEST_CONFLICT", reason: "termination_with_other_edits" },
            });
            expect(prismaService.$transaction).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(audit.create).not.toHaveBeenCalled();
        });

        it("W5 refuses a confirmed press with a legacy record binding", async () => {
            arrangeTermination(markerClient());
            const terminateService = jest.spyOn(service, "terminateService");
            try {
                await expect(service.update(
                    branchId, 1, { serviceStatus: "terminated", confirmTermination: true }, undefined,
                    {
                        selection: { caseId: "33333333-3333-4333-8333-333333333333", babyOrdinal: 1 },
                        actor: { userId: actor.userId, globalRole: "admin", branchRole: "admin" },
                    },
                )).rejects.toMatchObject({
                    status: 409,
                    response: { code: "REQUEST_CONFLICT", reason: "termination_with_other_edits" },
                });
                expect(prismaService.$transaction).not.toHaveBeenCalled();
                expect(terminateService).not.toHaveBeenCalled();
            } finally {
                terminateService.mockRestore();
            }
        });

        it("W5 runs the press with transport fields and reads the termination preview after commit", async () => {
            jest.useFakeTimers().setSystemTime(now);
            const { db, audit, jobs } = arrangeTermination(markerClient());
            jobs.findMany.mockResolvedValue([{ id: "job", ruleId: "auto-end", dedupeKey: "automatic-1", status: "pending" }]);
            let committed = false;
            prismaService.$transaction.mockImplementation(async (write) => {
                const result = await write(db);
                committed = true;
                return result;
            });
            const termination = { state: "pending" };
            const previewTermination = jest.fn().mockImplementation(async () => {
                expect(committed).toBe(true);
                return termination;
            });
            const withPreview = createServiceWith({ previewTermination });

            const result = await withPreview.update(branchId, 1, {
                serviceStatus: "terminated", confirmTermination: true, actorUserId: actor.userId,
                requireEndDateDecision: true, expectedEndDate: null, expectedAllocationVersion: "stale",
                expectedServiceDays: { allowSaturdayService: true, allowSundayService: true, allowHolidayService: true },
            });

            expectStatusOnlyWrite();
            expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
            expect(jobs.updateManyAndReturn).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: "canceled", cancelReason: "서비스 중단으로 취소" }),
            }));
            expect(audit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                action: CLIENT_TERMINATION_REQUESTED_ACTION, actorUserId: actor.userId,
            }) });
            expect(previewTermination).toHaveBeenCalledWith(branchId, 1, { actorUserId: actor.userId, now });
            expect(result).toMatchObject({ serviceStatus: "terminated", termination });
        });

        it("a confirmation flag alone follows the empty update path", async () => {
            const { audit } = arrangeTermination(markerClient());

            await service.update(branchId, 1, { confirmTermination: true });

            expect(prismaService.$transaction).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(audit.create).not.toHaveBeenCalled();
        });

        it("rejects a terminated echo when the locked client has already reverted", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(Object.assign(markerClient(), { serviceStatus: "terminated" }));
            prismaService.client.findUnique.mockResolvedValue(Object.assign(markerClient(), { serviceStatus: "active" }));

            await expect(service.update(branchId, 1, { serviceStatus: "terminated", name: "Edited" }))
                .rejects.toMatchObject({
                    status: 409,
                    response: { code: "REQUEST_CONFLICT", reason: "termination_requires_confirmation" },
                });
            expect(prismaService.client.findUnique).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 1 }, select: expect.objectContaining({ serviceStatus: true }),
            }));
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
        });

        it("answers successfully when the termination preview fails after a committed press", async () => {
            const { audit } = arrangeTermination(markerClient());
            const previewTermination = jest.fn().mockRejectedValue(new Error("preview failed"));
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            const withPreview = createServiceWith({ previewTermination });
            try {
                const result = await withPreview.terminateService(branchId, 1);

                expectStatusOnlyWrite();
                expect(audit.create).toHaveBeenCalledTimes(1);
                expect(result.serviceStatus).toBe("terminated");
                expect(result).not.toHaveProperty("termination");
                expect(warn).toHaveBeenCalledWith("Failed to read termination preview for client 1: preview failed");
            } finally {
                warn.mockRestore();
            }
        });

        const pressWithSchedule = async () => {
            jest.useFakeTimers().setSystemTime(now);
            const client = Object.assign(markerClient(), { branchId: windowBranchId, serviceStatus: "active" });
            const fixture = arrangeTermination(client);
            const row = {
                ...schedule, startDate: client.startDate, endDate: client.endDate, terminatedAt: null as Date | null,
            };
            prismaService.client.findUnique.mockImplementation(async () => fixture.storedClient());
            prismaService.employee_schedule.findMany.mockResolvedValue([row]);
            prismaService.employee_schedule.findFirst.mockImplementation(async ({ where }) => (
                where.terminatedAt === null && row.terminatedAt !== null ? null : row
            ));
            prismaService.employee_schedule.updateMany.mockImplementation(async ({ data }) => {
                row.terminatedAt = data.terminatedAt;
                return { count: 1 };
            });
            await service.terminateService(windowBranchId, 1);
            const requested = await fixture.audit.create.mock.results[0]!.value;
            fixture.audit.findFirst.mockResolvedValueOnce(requested).mockResolvedValueOnce(null);
            return { ...fixture, row, requested };
        };

        const expectScheduleAllocationClosed = ({ owners, tokens }: Awaited<ReturnType<typeof pressWithSchedule>>) => {
            expect(owners.updateMany).toHaveBeenCalledTimes(1);
            expect(owners.updateMany).toHaveBeenCalledWith({
                where: { ...scope, scheduleId: schedule.id, activeOwner: true },
                data: { activeOwner: null, endedAt: expect.any(Date) },
            });
            expect(tokens.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ branchId: windowBranchId, scheduleId: schedule.id }),
                data: expect.objectContaining({ revokedAt: expect.any(Date) }),
            }));
        };

        const expectRevertedInTransaction = async (
            fixture: Awaited<ReturnType<typeof pressWithSchedule>>,
            actorUserId: string | null,
            write: () => Promise<ClientEntity>,
        ) => {
            const { db, audit, owners, requested, row } = fixture;
            const tx = { ...db };
            prismaService.$transaction.mockImplementationOnce(async (callback) => callback(tx));
            const resolve = jest.spyOn(service, "resolvePendingTerminationInTransaction");
            await write();

            expect(resolve).toHaveBeenCalledWith(tx, scope, "reverted", { userId: actorUserId }, expect.any(Date));
            expectScheduleAllocationClosed(fixture);
            expect(audit.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({
                action: CLIENT_TERMINATION_SKIPPED_ACTION, reason: "reverted", actorUserId, correlationId: requested.id,
            }) });
            const resolutionOrder = audit.create.mock.invocationCallOrder[1]!;
            expect(owners.updateMany.mock.invocationCallOrder[0]).toBeLessThan(resolutionOrder);
            expect(resolutionOrder).toBeLessThan(prismaService.client.updateMany.mock.invocationCallOrder[1]!);
            expect(row.terminatedAt).toEqual(now);
        };

        it("S8 resolves an open marker in the update transaction and skips marker reads on later active saves", async () => {
            const fixture = await pressWithSchedule();

            await expectRevertedInTransaction(fixture, actor.userId, () =>
                service.update(windowBranchId, 1, { serviceStatus: "active", actorUserId: actor.userId }));
            expect(fixture.storedClient().serviceStatus).toBe("active");
            expect(fixture.audit.findFirst).toHaveBeenCalledTimes(2);

            await service.update(windowBranchId, 1, { name: "Later edit" });

            expect(fixture.audit.findFirst).toHaveBeenCalledTimes(2);
            expect(fixture.audit.create).toHaveBeenCalledTimes(2);
        });

        it.each([
            ["name-only edit", { name: "Edited" }, { name: "Edited" }],
            ["amount edit", { fullPrice: "2500000" }, { fullPrice: "2500000" }],
            ["terminated echo with a name edit", { serviceStatus: "terminated", name: "Edited" }, { name: "Edited" }],
        ])("W7 leaves the marker alone on a %s", async (_label, edits, expected) => {
            const { audit, owners, tokens } = await pressWithSchedule();

            await expect(service.update(windowBranchId, 1, edits)).resolves.toMatchObject({
                ...expected, serviceStatus: "terminated",
            });
            expect(audit.findFirst).not.toHaveBeenCalled();
            expect(owners.updateMany).not.toHaveBeenCalled();
            expect(tokens.updateMany).not.toHaveBeenCalled();
            expect(audit.create).toHaveBeenCalledTimes(1);
        });

        it("W7 leaves the marker alone on a status-only terminated echo", async () => {
            const { audit, owners, tokens } = await pressWithSchedule();

            await service.update(windowBranchId, 1, { serviceStatus: "terminated" });

            expect(audit.findFirst).not.toHaveBeenCalled();
            expect(owners.updateMany).not.toHaveBeenCalled();
            expect(tokens.updateMany).not.toHaveBeenCalled();
            expect(audit.create).toHaveBeenCalledTimes(1);
        });

        it("W8 appends a new requested marker with no window when the only schedule was already stamped", async () => {
            const { audit, requested } = await pressWithSchedule();
            expect(requested.afterPayload).toMatchObject({ window: { scheduleId: schedule.id }, stampedScheduleIds: [schedule.id] });
            await service.update(windowBranchId, 1, { serviceStatus: "active" });

            const nextDay = new Date("2026-12-11T06:00:00.000Z");
            jest.setSystemTime(nextDay);
            audit.create.mockImplementationOnce(async ({ data }) => ({ ...data, id: "request-2" }));
            await service.terminateService(windowBranchId, 1);

            expect(audit.create).toHaveBeenCalledTimes(3);
            expect(await audit.create.mock.results[2]!.value).toMatchObject({
                id: "request-2", action: CLIENT_TERMINATION_REQUESTED_ACTION, createdAt: nextDay,
                afterPayload: { window: null, stampedScheduleIds: [] },
            });
        });

        it("replacement resolves the locked terminated client's open marker before writing its new status", async () => {
            const fixture = await pressWithSchedule();
            findClientByIdUsecase.execute.mockResolvedValueOnce(Object.assign(markerClient(), { serviceStatus: "active" }));
            prismaService.employee_schedule.create.mockResolvedValue({ id: 90 });

            await expectRevertedInTransaction(fixture, null, () => service.requestReplacement(windowBranchId, 1, 7));
            expect(fixture.storedClient().serviceStatus).toBe("replacement_requested");
        });

        it("replacement reads no marker when the locked client is active", async () => {
            const { audit, storedClient } = arrangeTermination(Object.assign(markerClient(), { serviceStatus: "active" }));
            findClientByIdUsecase.execute.mockResolvedValueOnce(Object.assign(markerClient(), { serviceStatus: "terminated" }));
            prismaService.client.findUnique.mockImplementation(async () => storedClient());
            prismaService.employee_schedule.create.mockResolvedValue({ id: 90 });

            await service.requestReplacement(branchId, 1, 7);

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: 1, branchId }, data: { serviceStatus: "replacement_requested" },
            });
            expect(audit.findFirst).not.toHaveBeenCalled();
            expect(audit.create).not.toHaveBeenCalled();
        });

        it("should update client status to terminated and return unchanged dates and amounts", async () => {
            const client = markerClient();
            const { owners, tokens } = arrangeTermination(client);

            const result = await service.terminateService(branchId, 1, "Client requested");

            expect(findClientByIdUsecase.execute).toHaveBeenCalledWith(branchId, 1);
            expectStatusOnlyWrite();
            expect(result).toMatchObject({
                serviceStatus: "terminated", startDate: client.startDate, endDate: client.endDate,
                duration: 10, fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
                serviceRecordFinalized: false, serviceRecordCompleted: false,
            });
            expect(serviceRecordLifecycleService.validatePeriodChange).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
            expect(owners.updateMany).not.toHaveBeenCalled();
            expect(tokens.updateMany).not.toHaveBeenCalled();
        });

        it("keeps null duration even when both service dates are stored", async () => {
            const client = Object.assign(markerClient(), { duration: null });
            arrangeTermination(client);
            const realUpdate = new UpdateClientUsecase(clientRepository, holidayCalendar);
            updateClientUsecase.execute.mockImplementation(realUpdate.execute.bind(realUpdate));

            const result = await service.terminateService(branchId, 1);

            expectStatusOnlyWrite();
            expect(result.duration).toBeNull();
        });

        it("should terminate without reason", async () => {
            const { audit } = arrangeTermination();

            await service.terminateService(branchId, 1);

            expectStatusOnlyWrite();
            expect(audit.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ action: CLIENT_TERMINATION_REQUESTED_ACTION, actorUserId: null }),
            });
        });

        it("should sync client trigger rules with includePast=false", async () => {
            arrangeTermination();

            await service.terminateService(branchId, 1);

            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(branchId, 1, false);
        });

        it("records termination on its own column instead of overwriting end_date", async () => {
            arrangeTermination();

            await service.terminateService(branchId, 1);

            const call = prismaService.employee_schedule.updateMany.mock.calls[0][0];
            expect(call.data).toEqual({ terminatedAt: expect.any(Date) });
            expect(call.data).not.toHaveProperty("endDate");
        });

        it("scopes the schedule write to the branch and skips already-terminated rows", async () => {
            arrangeTermination();

            await service.terminateService(branchId, 1);

            expect(prismaService.employee_schedule.updateMany.mock.calls[0][0].where).toEqual({
                clientId: 1, branchId, replaced: false, terminatedAt: null,
            });
        });

        it("should throw NotFoundException", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(null);

            const error = await service.terminateService(branchId, 999).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(NotFoundException);
            expect((error as NotFoundException).getResponse()).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
        });

        it("uses the KST day when the write-set locks finish across midnight", async () => {
            jest.useFakeTimers().setSystemTime(new Date("2026-12-10T14:59:59.999Z"));
            const { audit } = arrangeTermination();
            prismaService.$queryRaw.mockImplementation(async () => {
                jest.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
                return [{ id: 1 }];
            });

            await service.terminateService(branchId, 1);

            expect(audit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                createdAt: new Date("2026-12-10T15:00:00.000Z"),
                afterPayload: expect.objectContaining({ closesAt: "2026-12-11T15:00:00.000Z" }),
            }) });
        });

        it("captures binding and snapshot first and appends the marker last in the core", async () => {
            jest.useFakeTimers().setSystemTime(new Date("2026-12-10T06:00:01.000Z"));
            const client = markerClient();
            const { db, audit, jobs } = arrangeTermination(client);
            const appendScheduleWriteFence = jest.fn();
            const withFence = createServiceWith({ agentAutomationRecordStore: { appendScheduleWriteFence } });
            prismaService.client.findFirst.mockImplementation(async ({ select }) =>
                select.fetalConfirmation ? { fetalConfirmation: null } : client);
            const schedules = [
                { ...schedule, id: 39 },
                { ...schedule, id: 40, replaced: true },
                { ...schedule, id: 41, terminatedAt: earlierStamp },
                { ...schedule },
                { ...schedule, id: 43, terminatedAt: earlierStamp },
                { ...schedule, id: 44, replaced: true },
            ];
            prismaService.employee_schedule.findMany.mockImplementation(async ({ where }) =>
                schedules.filter((row) => where.replaced === undefined || row.replaced === where.replaced));
            prismaService.employee_schedule.findFirst.mockImplementation(async ({ where, orderBy }) => schedules
                .filter((row) => row.replaced === where.replaced && row.terminatedAt === where.terminatedAt)
                .sort((a, b) => orderBy.id === "desc" ? b.id - a.id : a.id - b.id)[0] ?? null);
            const cases = [{ id: unboundCase.id, status: "IN_PROGRESS", version: 7, requiredSessionCount: 10 }];
            prismaService.service_record_case.findMany.mockImplementation(async ({ select }) =>
                select.requiredSessionCount ? cases : [unboundCase]);
            prismaService.service_record_case.findFirst.mockResolvedValue(unboundCase);
            prismaService.employee_schedule.updateMany.mockImplementation(async ({ data }) => {
                for (const row of schedules) {
                    if (!row.replaced && row.terminatedAt === null) row.terminatedAt = data.terminatedAt;
                }
                return { count: 2 };
            });
            serviceRecordLifecycleService.markTerminated.mockImplementation(async () => {
                cases[0]!.status = "TERMINATED_REVIEW_REQUIRED";
                cases[0]!.version++;
            });

            const result = await withFence.terminateInTransaction(db, scope, actor, now, {
                expectedClientVersion: clientAgentTargetVersion(client),
            });

            expect(result).toMatchObject({ alreadyTerminated: false, marker: { id: "request-1" } });
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).toHaveBeenCalledWith(db, windowBranchId, 1, client);
            expect(client.serviceStatus).toBe("pending");
            expect(appendScheduleWriteFence).toHaveBeenCalledTimes(1);
            expect(appendScheduleWriteFence).toHaveBeenCalledWith(db, {
                ...scope, mutationId: expect.stringMatching(/^[\da-f-]{36}$/), scheduleIds: [39, 40, 41, 42, 43, 44],
            });
            const markerCaseReadIndex = prismaService.service_record_case.findMany.mock.calls
                .findIndex(([{ select }]) => select.requiredSessionCount);
            const order = [
                prismaService.employee_schedule.findFirst.mock.invocationCallOrder[0],
                prismaService.employee_schedule.findMany.mock.invocationCallOrder[0],
                prismaService.client.updateMany.mock.invocationCallOrder[0],
                serviceRecordLinkService.recordClientTransitionInTransaction.mock.invocationCallOrder[0],
                appendScheduleWriteFence.mock.invocationCallOrder[0],
                prismaService.service_record_case.findMany.mock.invocationCallOrder[markerCaseReadIndex],
                prismaService.employee_schedule.updateMany.mock.invocationCallOrder[0],
                serviceRecordLifecycleService.markTerminated.mock.invocationCallOrder[0],
                jobs.findMany.mock.invocationCallOrder[0],
                audit.create.mock.invocationCallOrder[0],
            ];
            expect(order).toEqual([...order].sort((a, b) => a! - b!));
            expect(prismaService.employee_schedule.updateMany.mock.calls[0][0].data).toEqual({ terminatedAt: now });
            expect(serviceRecordLifecycleService.markTerminated).toHaveBeenCalledWith(1, db, windowBranchId);
            expect(audit.create).toHaveBeenCalledWith({ data: {
                branchId: windowBranchId, tenantId: windowBranchId, targetType: "client", targetId: "1",
                action: CLIENT_TERMINATION_REQUESTED_ACTION, source: "client-termination",
                actorUserId: actor.userId, outcome: "requested", createdAt: now,
                afterPayload: {
                    terminatedAt: "2026-12-10T06:00:00.000Z", closesAt: "2026-12-10T15:00:00.000Z",
                    window: { scheduleId: 42, employeeIds: [12] }, stampedScheduleIds: [39, 42],
                },
                beforePayload: {
                    snapshot: {
                        client: {
                            startDate: "2026-12-01", endDate: "2026-12-14", duration: 10,
                            fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
                            originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                        },
                        schedules: [39, 41, 42, 43].map((id) => ({
                            id, primaryEmployeeId: 12, secondaryEmployeeId: null, teamSlotEmployeeIds: [], ownerAssignments: [],
                        })),
                    },
                    cases: [{ id: unboundCase.id, status: "IN_PROGRESS", version: 7, count: 10 }],
                },
            } });
        });

        it("captures only active team slots and current owners in the snapshot", async () => {
            const { db } = arrangeTermination(markerClient());
            const teamSlot = { branchId: windowBranchId, employeeId: 8, active: true };
            const teamSlots = [teamSlot, { ...teamSlot, employeeId: 9, active: false }];
            const owner = { branchId: windowBranchId, babyId: "baby-a", employeeId: 8, activeOwner: true, endedAt: null };
            const assignments = [
                owner,
                { ...owner, employeeId: 9, endedAt: earlierStamp },
                { ...owner, employeeId: 10, activeOwner: false },
            ];
            prismaService.employee_schedule.findMany.mockImplementation(async ({ select }) => {
                const { where: slotWhere } = select.recordTeamSlots;
                const { where: ownerWhere } = select.recordBabyAssignments;
                return [{
                    ...schedule,
                    recordTeamSlots: teamSlots.filter((row) => row.branchId === slotWhere.branchId
                        && (slotWhere.active === undefined || row.active === slotWhere.active)),
                    recordBabyAssignments: assignments.filter((row) => row.branchId === ownerWhere.branchId
                        && (ownerWhere.activeOwner === undefined || row.activeOwner === ownerWhere.activeOwner)
                        && (ownerWhere.endedAt === undefined || row.endedAt === ownerWhere.endedAt)),
                }];
            });

            const result = await service.terminateInTransaction(db, scope, actor, now);

            expect(result).toMatchObject({
                alreadyTerminated: false,
                marker: { snapshot: { schedules: [{
                    id: schedule.id, teamSlotEmployeeIds: [8], ownerAssignments: ["baby-a:8"],
                }] } },
            });
        });

        it("captures only eligible baby owners, without adding the primary for twins", async () => {
            const { db, babies } = arrangeTermination();
            babies.findMany.mockResolvedValue([{ id: "baby-a", active: true }, { id: "baby-b", active: true }]);
            prismaService.client.findFirst.mockImplementation(async ({ select }) =>
                select.fetalConfirmation ? { fetalConfirmation: "CONFIRMED" } : markerClient());
            prismaService.service_record_case.findMany.mockResolvedValue([unboundCase]);
            const owner = {
                babyId: "baby-a", employeeId: 8, activeOwner: true, endedAt: null,
                teamSlot: { active: true }, employee: windowEmployee, baby: { active: true, recordCase: { finalizedAt: null } },
            };
            const assignments = [
                owner, { ...owner, babyId: "baby-b", employeeId: 6 },
                { ...owner, employeeId: 4, teamSlot: { active: false } },
                { ...owner, employeeId: 3, endedAt: earlierStamp },
                { ...owner, employeeId: 2, employee: { ...windowEmployee, deletedAt: earlierStamp } },
                { ...owner, employeeId: 1, employee: { ...windowEmployee, phone: null } },
                { ...owner, employeeId: 10, baby: { active: true, recordCase: { finalizedAt: earlierStamp } } },
                { ...owner, employeeId: 11, baby: { active: true, recordCase: null } },
            ];
            prismaService.employee_schedule.findFirst.mockImplementation(async ({ select }) => {
                const { where } = select.recordBabyAssignments;
                return { ...schedule, recordBabyAssignments: assignments.filter((row) =>
                    row.activeOwner === where.activeOwner && row.endedAt === where.endedAt
                    && row.teamSlot.active === where.teamSlot.active && row.baby.active === where.baby.active) };
            });

            const result = await service.terminateInTransaction(db, scope, actor, now);

            expect(result).toMatchObject({
                alreadyTerminated: false, marker: { window: { scheduleId: 42, employeeIds: [6, 8] } },
            });
            expect(prismaService.service_record_case.findFirst).not.toHaveBeenCalled();
        });

        it.each([false, true])("checks singleton unbound ownership and conflicting history=%s", async (conflict) => {
            const { db, babies, owners } = arrangeTermination();
            babies.findMany.mockResolvedValue([{ id: "baby-a", active: true }]);
            prismaService.client.findFirst.mockImplementation(async ({ select }) =>
                select.fetalConfirmation ? { fetalConfirmation: "CONFIRMED" } : markerClient());
            prismaService.service_record_case.findMany.mockResolvedValue([unboundCase]);
            prismaService.service_record_case.findFirst.mockResolvedValue(unboundCase);
            prismaService.employee_schedule.findFirst.mockResolvedValueOnce({
                ...schedule, recordBabyAssignments: [{
                    babyId: "baby-a", employeeId: 12, employee: windowEmployee, baby: { recordCase: null },
                }],
            });
            owners.findFirst.mockResolvedValue(conflict ? { id: "past-other-owner" } : null);

            const result = await service.terminateInTransaction(db, scope, actor, now);

            expect(result).toMatchObject({
                alreadyTerminated: false, marker: { window: { scheduleId: 42, employeeIds: conflict ? [] : [12] } },
            });
            expect(owners.findFirst).toHaveBeenCalledTimes(1);
        });

        it("excludes the primary from the record window when the unbound case is finalized", async () => {
            const { db } = arrangeTermination(markerClient());
            const finalizedCase = {
                ...unboundCase, finalizedAt: earlierStamp, status: "COMPLETED", version: 7, requiredSessionCount: 10,
            };
            prismaService.employee_schedule.findFirst.mockResolvedValue(schedule);
            prismaService.service_record_case.findMany.mockResolvedValue([finalizedCase]);
            prismaService.service_record_case.findFirst.mockResolvedValue({ finalizedAt: finalizedCase.finalizedAt });

            const result = await service.terminateInTransaction(db, scope, actor, now);

            expect(prismaService.service_record_case.findFirst).toHaveBeenCalledWith({
                where: { ...scope, id: finalizedCase.id }, select: { finalizedAt: true },
            });
            expect(result).toMatchObject({
                alreadyTerminated: false, marker: { window: { scheduleId: schedule.id, employeeIds: [] } },
            });
        });

        it("writes a marker with no record window when there is no live schedule", async () => {
            const { db, audit } = arrangeTermination();

            const result = await service.terminateInTransaction(db, scope, { userId: "invalid" }, now);

            expect(result).toMatchObject({
                alreadyTerminated: false, marker: { window: null, stampedScheduleIds: [], actorUserId: null },
            });
            expect(audit.create).toHaveBeenCalledTimes(1);
        });

        it("cancels automatic jobs with the termination reason and leaves the manual receipt job intact", async () => {
            const { db, jobs } = arrangeTermination();
            const job = { id: "automatic", ruleId: "auto-end", dedupeKey: "automatic-1", status: "pending" };
            jobs.findMany.mockResolvedValue([
                job, { ...job, id: "survey", ruleId: "auto-survey", dedupeKey: "survey-1", status: "needs_setup" },
                { ...job, id: "manual", ruleId: SERVICE_END_NOTICE_RULE_ID,
                    dedupeKey: `${SERVICE_END_NOTICE_RULE_ID}:client:1:manual:${actor.userId}` },
            ]);

            await service.terminateInTransaction(db, scope, actor, now);

            expect(jobs.updateManyAndReturn).toHaveBeenCalledTimes(1);
            expect(jobs.updateManyAndReturn).toHaveBeenCalledWith({
                where: expect.objectContaining({ ...scope, OR: [
                    { id: "automatic", ruleId: "auto-end", dedupeKey: "automatic-1" },
                    { id: "survey", ruleId: "auto-survey", dedupeKey: "survey-1" },
                ] }),
                data: expect.objectContaining({ status: "canceled", canceledAt: now, cancelReason: "서비스 중단으로 취소" }),
                select: { id: true },
            });
        });

        it("leaves cancellation to the caller when messages is caller", async () => {
            const { db, jobs, audit } = arrangeTermination();

            await service.terminateInTransaction(db, scope, actor, now, { messages: "caller" });

            expect(jobs.findMany).not.toHaveBeenCalled();
            expect(jobs.updateManyAndReturn).not.toHaveBeenCalled();
            expect(audit.create).toHaveBeenCalledTimes(1);
        });

        it("presses twice with the same answer shape and no second termination write", async () => {
            const { db, audit, jobs } = arrangeTermination();

            const first = await service.terminateService(branchId, 1);
            const second = await service.terminateService(branchId, 1);

            expect(second).toEqual(first);
            expectStatusOnlyWrite();
            expect(audit.create).toHaveBeenCalledTimes(1);
            expect(prismaService.employee_schedule.updateMany).toHaveBeenCalledTimes(1);
            expect(serviceRecordLifecycleService.markTerminated).toHaveBeenCalledTimes(1);
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).toHaveBeenCalledTimes(1);
            expect(jobs.findMany).toHaveBeenCalledTimes(1);
            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledTimes(1);
            await expect(service.terminateInTransaction(db, { branchId, clientId: 1 }, actor, now))
                .resolves.toEqual({ alreadyTerminated: true });
        });

        it("rejects an expected version mismatch before any write", async () => {
            const { db, audit, jobs } = arrangeTermination();
            const appendScheduleWriteFence = jest.fn();
            const withFence = createServiceWith({ agentAutomationRecordStore: { appendScheduleWriteFence } });

            await expect(withFence.terminateInTransaction(db, scope, actor, now, { expectedClientVersion: "stale" }))
                .rejects.toThrow(ClientTargetVersionMismatchError);

            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).not.toHaveBeenCalled();
            expect(appendScheduleWriteFence).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.markTerminated).not.toHaveBeenCalled();
            expect(jobs.findMany).not.toHaveBeenCalled();
            expect(audit.create).not.toHaveBeenCalled();
        });

        describe("resolvePendingTerminationInTransaction", () => {
            const request = {
                id: "request-1", createdAt: now, actorUserId: actor.userId,
                afterPayload: {
                    terminatedAt: now.toISOString(), closesAt: "2026-12-10T15:00:00.000Z",
                    window: { scheduleId: 42, employeeIds: [12] }, stampedScheduleIds: [41, 42],
                },
                beforePayload: { snapshot: { client: {
                    startDate: null, endDate: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
                    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                }, schedules: [] }, cases: [] },
            };

            it.each(["reverted", "superseded"] as const)("closes every stamped schedule and records it as %s", async (reason) => {
                const { db, audit, owners } = arrangeTermination();
                audit.findFirst.mockResolvedValueOnce(request).mockResolvedValueOnce(null);

                await expect(service.resolvePendingTerminationInTransaction(db, scope, reason, actor, now)).resolves.toBe(true);

                expect(owners.updateMany).toHaveBeenCalledTimes(2);
                for (const id of [41, 42]) {
                    expect(owners.updateMany).toHaveBeenCalledWith({
                        where: { ...scope, scheduleId: id, activeOwner: true },
                        data: { activeOwner: null, endedAt: expect.any(Date) },
                    });
                }
                expect(audit.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                    action: CLIENT_TERMINATION_SKIPPED_ACTION, reason, correlationId: request.id, actorUserId: actor.userId,
                }) });
                expect(owners.updateMany.mock.invocationCallOrder[1]!).toBeLessThan(audit.create.mock.invocationCallOrder[0]!);
                expect(prismaService.employee_schedule.updateMany).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            });

            it.each([null, request])("leaves allocations alone without a pending marker (%p)", async (latest) => {
                const { db, audit, owners, tokens } = arrangeTermination();
                audit.findFirst.mockResolvedValueOnce(latest).mockResolvedValueOnce({
                    id: "resolution-1", action: CLIENT_TERMINATION_SKIPPED_ACTION,
                });

                await expect(service.resolvePendingTerminationInTransaction(db, scope, "reverted", actor, now)).resolves.toBe(false);

                expect(owners.updateMany).not.toHaveBeenCalled();
                expect(tokens.updateMany).not.toHaveBeenCalled();
                expect(audit.create).not.toHaveBeenCalled();
            });
        });
    });

    // ============================================
    // requestReplacement
    // ============================================
    describe("requestReplacement", () => {
        it("derives replacement timing and address from the client reread after locking", async () => {
            jest.useFakeTimers().setSystemTime(new Date("2024-03-15T01:00:00.000Z"));
            try {
                const staleClient = createClientEntity();
                staleClient.address = "stale address";
                staleClient.endDate = new Date("2024-03-20T00:00:00.000Z");
                const lockedClient = createClientEntity();
                lockedClient.address = "locked address";
                lockedClient.endDate = new Date("2024-06-01T00:00:00.000Z");
                findClientByIdUsecase.execute.mockResolvedValue(staleClient);
                prismaService.client.findUnique.mockResolvedValue(lockedClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                prismaService.employee_schedule.create.mockResolvedValue({ id: 90, clientId: lockedClient.id });

                await service.requestReplacement(branchId, lockedClient.id, 7);

                expect(prismaService.client.findUnique).toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        workAddress: "locked address",
                        // Date-only: the KST calendar day of the instant, midnight UTC.
                        startDate: new Date("2024-03-15T00:00:00.000Z"),
                        endDate: new Date("2024-06-01T00:00:00.000Z"),
                    }),
                });
            } finally {
                jest.useRealTimers();
            }
        });

        // Incident: a replacement completed at 2026-10-17T16:33Z (KST 2026-10-18 01:33)
        // was stored as 2026-10-17 because the UTC date of the instant was used.
        describe("handover date follows the Korean calendar day", () => {
            const DEFAULT_SERVICE_PERIOD_MS = 365 * 24 * 60 * 60 * 1000;
            const arrange = (currentScheduleStartDate: Date) => {
                const client = createClientEntity();
                client.endDate = new Date("2027-06-01T00:00:00.000Z");
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.client.findUnique.mockResolvedValue(client);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: null,
                    startDate: currentScheduleStartDate,
                });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
            };
            const written = () => ({
                outgoingEndDate: prismaService.employee_schedule.update.mock.calls[0][0].data.endDate as Date,
                incomingStartDate: prismaService.employee_schedule.create.mock.calls[0][0].data.startDate as Date,
                incomingEndDate: prismaService.employee_schedule.create.mock.calls[0][0].data.endDate as Date,
            });

            it("dates a replacement made after KST midnight by the KST day, not the UTC day", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T16:33:00.000Z"));
                try {
                    arrange(new Date("2026-01-01T00:00:00.000Z"));

                    await service.requestReplacement(branchId, 1, 7);

                    const { outgoingEndDate, incomingStartDate, incomingEndDate } = written();
                    expect(outgoingEndDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                    expect(incomingStartDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                    expect(incomingEndDate.getTime()).toBeGreaterThanOrEqual(incomingStartDate.getTime());
                } finally {
                    jest.useRealTimers();
                }
            });

            it("keeps the same KST day one minute before KST midnight", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T14:59:00.000Z"));
                try {
                    arrange(new Date("2026-01-01T00:00:00.000Z"));

                    await service.requestReplacement(branchId, 1, 7);

                    const { outgoingEndDate, incomingStartDate } = written();
                    expect(outgoingEndDate).toEqual(new Date("2026-10-17T00:00:00.000Z"));
                    expect(incomingStartDate).toEqual(new Date("2026-10-17T00:00:00.000Z"));
                } finally {
                    jest.useRealTimers();
                }
            });

            it("does not clamp the incoming start when the outgoing schedule has not started yet", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T16:33:00.000Z"));
                try {
                    arrange(new Date("2026-10-20T00:00:00.000Z"));

                    await service.requestReplacement(branchId, 1, 7);

                    const { outgoingEndDate, incomingStartDate } = written();
                    // Outgoing keeps its own start as its end; incoming starts on the handover day.
                    expect(outgoingEndDate).toEqual(new Date("2026-10-20T00:00:00.000Z"));
                    expect(incomingStartDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                } finally {
                    jest.useRealTimers();
                }
            });

            it("derives the default replacement end from the KST day when the contract has ended", async () => {
                jest.useFakeTimers().setSystemTime(new Date("2026-10-17T16:33:00.000Z"));
                try {
                    arrange(new Date("2026-01-01T00:00:00.000Z"));
                    const ended = createClientEntity();
                    ended.endDate = new Date("2026-10-17T00:00:00.000Z");
                    prismaService.client.findUnique.mockResolvedValue(ended);

                    await service.requestReplacement(branchId, 1, 7);

                    const { incomingStartDate, incomingEndDate } = written();
                    expect(incomingStartDate).toEqual(new Date("2026-10-18T00:00:00.000Z"));
                    expect(incomingEndDate.getTime()).toBe(incomingStartDate.getTime() + DEFAULT_SERVICE_PERIOD_MS);
                } finally {
                    jest.useRealTimers();
                }
            });
        });

        describe("rule 기록-09: a 예약 전 client cannot request a replacement", () => {
            const expectRefusedWithoutWrites = async (): Promise<void> => {
                await expect(service.requestReplacement(branchId, 1, 7)).rejects.toMatchObject({
                    status: 400,
                    response: {
                        code: "VALIDATION_FAILED",
                        errors: [{
                            pointer: "/id",
                            code: "INVALID_VALUE",
                            detail: "예약 전 고객은 제공인력 교체를 요청할 수 없습니다",
                        }],
                    },
                });
                expect(prismaService.client.updateMany).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
                expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            };

            it("refuses a stored pre_booking client that has both dates", async () => {
                const client = createClientEntity();
                Object.assign(client, { bookingConfirmedAt: null });
                client.serviceStatus = "pre_booking";
                findClientByIdUsecase.execute.mockResolvedValue(client);

                await expectRefusedWithoutWrites();
            });

            it("refuses an unconfirmed stored waiting client with both dates", async () => {
                const client = Object.assign(createClientEntity(), { bookingConfirmedAt: null, serviceStatus: "waiting" });
                findClientByIdUsecase.execute.mockResolvedValue(client);
                await expectRefusedWithoutWrites();
            });

            it("refuses a client without an end date (stored status null)", async () => {
                const client = createClientEntity();
                client.serviceStatus = null;
                client.endDate = null;
                findClientByIdUsecase.execute.mockResolvedValue(client);

                await expectRefusedWithoutWrites();
            });

            it("decides on the locked re-read, not the preflight snapshot", async () => {
                const preflight = createClientEntity();
                preflight.serviceStatus = "waiting";
                const locked = createClientEntity();
                locked.serviceStatus = "pre_booking";
                Object.assign(locked, { bookingConfirmedAt: null });
                findClientByIdUsecase.execute.mockResolvedValue(preflight);
                prismaService.client.findUnique.mockResolvedValue(locked);

                await expectRefusedWithoutWrites();
            });

            it("still proceeds for a stored waiting client with both dates", async () => {
                const client = createClientEntity();
                client.serviceStatus = "waiting";
                findClientByIdUsecase.execute.mockResolvedValue(client);
                prismaService.employee_schedule.findFirst.mockResolvedValue(null);
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });

                await service.requestReplacement(branchId, 1, 7);

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: { serviceStatus: "replacement_requested" },
                });
                expect(serviceRecordLifecycleService.ensureAllForClient).toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(20);
            });
        });

        it("rejects employees outside the client branch", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());
            prismaService.employee.findMany.mockResolvedValue([]);

            await expect(service.requestReplacement(branchId, 1, 99)).rejects.toMatchObject({ status: 400 });
        });

        it("rejects the same primary and secondary employee", async () => {
            findClientByIdUsecase.execute.mockResolvedValue(createClientEntity());

            await expect(service.requestReplacement(branchId, 1, 7, 7))
                .rejects.toMatchObject({
                    response: {
                        code: "VALIDATION_FAILED",
                        errors: [{ pointer: "/newSecondaryEmployeeId", code: "INVALID_FORMAT" }],
                    },
                });
        });

        it("keeps status and existing schedule unchanged when replacement schedule creation fails", async () => {
            const client = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(client);
            const persisted = { serviceStatus: "pending", replaced: false };
            prismaService.employee_schedule.findFirst.mockResolvedValue({ id: 10 });
            prismaService.client.updateMany.mockImplementation(async ({ data }) => {
                persisted.serviceStatus = data.serviceStatus;
                return { count: 1 };
            });
            prismaService.employee_schedule.update.mockImplementation(async () => {
                persisted.replaced = true;
                return {};
            });
            prismaService.employee_schedule.create.mockRejectedValue(new Error("schedule create failed"));
            prismaService.$transaction.mockImplementation(async (callback) => {
                const snapshot = { ...persisted };
                try {
                    return await callback(prismaService);
                } catch (error) {
                    Object.assign(persisted, snapshot);
                    throw error;
                }
            });

            await expect(service.requestReplacement(branchId, 1, 7)).rejects.toThrow("schedule create failed");
            expect(persisted).toEqual({ serviceStatus: "pending", replaced: false });
            expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
        });

        describe("given existing client and new employee", () => {
            it("should update status to replacement_requested and create new schedule", async () => {
                // Arrange
                const mockClient = createClientEntity();
                const updatedClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000", new Date(), new Date("2024-06-01"),
                    false, true, "900101", "replacement_requested", false, null,
                    null, null, null, null, false, null, undefined, new Date("2024-01-01")
                );
                findClientByIdUsecase.execute
                    .mockResolvedValueOnce(mockClient)
                    .mockResolvedValueOnce(updatedClient);
                updateClientUsecase.execute.mockResolvedValue(updatedClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: 1,
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: null,
                });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });

                // Act
                const result = await service.requestReplacement(branchId, 1, 7, 8);

                // Assert
                // Should update status
                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: { serviceStatus: "replacement_requested" },
                });
                // Should mark old schedule as replaced
                expect(prismaService.employee_schedule.update).toHaveBeenCalledWith({
                    where: { id: 10 },
                    data: { replaced: true, endDate: expect.any(Date) },
                });
                // Should create new schedule with new employees
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: 1,
                        primaryEmployeeId: 7,
                        secondaryEmployeeId: 8,
                        replaced: false,
                    }),
                });
                expect(result.serviceStatus).toBe("replacement_requested");
                expect(serviceRecordLinkService.revoke).toHaveBeenCalledWith(10);
                expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(20);
            });

            it("keeps the committed replacement and logs when link revocation fails", async () => {
                const mockClient = createClientEntity();
                const updatedClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000", new Date(), new Date("2024-06-01"),
                    false, true, "900101", "replacement_requested", false, null
                );
                findClientByIdUsecase.execute
                    .mockResolvedValueOnce(mockClient)
                    .mockResolvedValueOnce(updatedClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue({ id: 10 });
                prismaService.employee_schedule.update.mockResolvedValue({});
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });
                serviceRecordLinkService.revoke.mockRejectedValue(new Error("revoke failed"));
                const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation();

                await expect(service.requestReplacement(branchId, 1, 7)).resolves.toBe(updatedClient);

                expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                    where: { id: 1, branchId },
                    data: { serviceStatus: "replacement_requested" },
                });
                expect(prismaService.employee_schedule.update).toHaveBeenCalledWith({
                    where: { id: 10 },
                    data: { replaced: true, endDate: expect.any(Date) },
                });
                expect(errorLog).toHaveBeenCalledWith(expect.stringContaining(
                    "[SERVICE_RECORD_LINK_REVOKE_FAILED] 제공기록지 링크 폐기 실패 — 고객 1",
                ));
            });

            it("should handle replacement with primary employee only", async () => {
                // Arrange
                const mockClient = createClientEntity();
                const updatedClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000", new Date(), new Date("2024-06-01"),
                    false, true, "900101", "replacement_requested", false, null
                );
                findClientByIdUsecase.execute
                    .mockResolvedValueOnce(mockClient)
                    .mockResolvedValueOnce(updatedClient);
                updateClientUsecase.execute.mockResolvedValue(updatedClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue(null); // No existing schedule
                prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: 1 });

                // Act
                await service.requestReplacement(branchId, 1, 7);

                // Assert
                expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                    data: expect.objectContaining({
                        clientId: 1,
                        primaryEmployeeId: 7,
                        secondaryEmployeeId: null,
                        replaced: false,
                    }),
                });
            });
        });

        describe("given non-existent client", () => {
            it("should throw NotFoundException", async () => {
                // Arrange
                findClientByIdUsecase.execute.mockResolvedValue(null);

                // Act & Assert
                const error = await service.requestReplacement(branchId, 999, 7).catch((cause: unknown) => cause);
                expect(error).toBeInstanceOf(NotFoundException);
                expect((error as NotFoundException).getResponse()).toMatchObject({
                    code: "RESOURCE_NOT_FOUND",
                });
            });
        });
    });

    describe("retained assignment eligibility", () => {
        type EmployeeCandidate = {
            id: number;
            branchId: string;
            deletedAt: Date | null;
            openToNextWork: boolean;
        };

        const candidate = (id: number, overrides: Partial<EmployeeCandidate> = {}): EmployeeCandidate => ({
            id,
            branchId,
            deletedAt: null,
            openToNextWork: true,
            ...overrides,
        });

        it("allows an unavailable retained primary when adding an available secondary", async () => {
            const existingClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(5, { openToNextWork: false }),
                candidate(8),
            ]);
            prismaService.employee_schedule.update.mockResolvedValue({});
            prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: existingClient.id });

            await expect(service.update(branchId, existingClient.id, { secondaryEmployeeId: 8 }))
                .resolves.toBe(existingClient);

            expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 8,
                    replaced: false,
                }),
            });
        });

        it("rejects an unavailable newly added secondary while retaining an unavailable primary", async () => {
            const existingClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(5, { openToNextWork: false }),
                candidate(8, { openToNextWork: false }),
            ]);

            await expect(service.update(branchId, existingClient.id, { secondaryEmployeeId: 8 }))
                .rejects.toBeInstanceOf(BadRequestException);

            expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        });

        it.each([
            ["wrong branch", candidate(5, { branchId: "branch-b", openToNextWork: false })],
            ["soft deleted", candidate(5, {
                deletedAt: new Date("2026-01-01T00:00:00.000Z"),
                openToNextWork: false,
            })],
        ])("still rejects a retained %s employee", async (_label, retainedEmployee) => {
            const existingClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
            });
            prismaService.employee.findMany.mockResolvedValue([retainedEmployee, candidate(8)]);

            await expect(service.update(branchId, existingClient.id, { secondaryEmployeeId: 8 }))
                .rejects.toBeInstanceOf(BadRequestException);

            expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
        });

        it("allows an unavailable retained primary when duplicate-client reuse adds an available secondary", async () => {
            const existingClient = createClientEntity();
            clientRepository.findByPhone.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(5, { openToNextWork: false }),
                candidate(8),
            ]);
            prismaService.employee_schedule.create.mockResolvedValue({ id: 33, clientId: existingClient.id });

            await expect(service.create(branchId, {
                name: "Existing Client",
                phone: existingClient.phone,
                secondaryEmployeeId: 8,
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                reuseExistingClient: true,
            })).resolves.toBe(existingClient);

            expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    primaryEmployeeId: 5,
                    secondaryEmployeeId: 8,
                    replaced: false,
                }),
            });
        });

        it("rejects an unavailable newly added secondary during duplicate-client reuse", async () => {
            const existingClient = createClientEntity();
            clientRepository.findByPhone.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: null,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(5, { openToNextWork: false }),
                candidate(8, { openToNextWork: false }),
            ]);

            await expect(service.create(branchId, {
                name: "Existing Client",
                phone: existingClient.phone,
                secondaryEmployeeId: 8,
                careCenter: false,
                voucherClient: true,
                breastPump: false,
                reuseExistingClient: true,
            })).rejects.toBeInstanceOf(BadRequestException);

            expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
        });

        it("allows an unavailable retained counterpart in a replacement request", async () => {
            const existingClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: 6,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(7),
                candidate(6, { openToNextWork: false }),
            ]);
            prismaService.employee_schedule.update.mockResolvedValue({});
            prismaService.employee_schedule.create.mockResolvedValue({ id: 20, clientId: existingClient.id });

            await expect(service.requestReplacement(branchId, existingClient.id, 7, 6))
                .resolves.toBe(existingClient);

            expect(prismaService.employee_schedule.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    primaryEmployeeId: 7,
                    secondaryEmployeeId: 6,
                    replaced: false,
                }),
            });
        });

        it("rejects an unavailable newly requested replacement employee", async () => {
            const existingClient = createClientEntity();
            findClientByIdUsecase.execute.mockResolvedValue(existingClient);
            prismaService.employee_schedule.findFirst.mockResolvedValue({
                id: 10,
                clientId: existingClient.id,
                primaryEmployeeId: 5,
                secondaryEmployeeId: 6,
            });
            prismaService.employee.findMany.mockResolvedValue([
                candidate(7, { openToNextWork: false }),
                candidate(6, { openToNextWork: false }),
            ]);

            await expect(service.requestReplacement(branchId, existingClient.id, 7, 6))
                .rejects.toBeInstanceOf(BadRequestException);

            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
        });
    });

    describe("assignment eligibility refusal", () => {
        type EmployeeCandidate = {
            id: number;
            branchId: string;
            deletedAt: Date | null;
            openToNextWork: boolean;
        };

        const eligible = (id = 2): EmployeeCandidate => ({
            id,
            branchId,
            deletedAt: null,
            openToNextWork: true,
        });

        const invalidCases: Array<[
            string,
            EmployeeCandidate[],
            number,
            number | null,
        ]> = [
            ["wrong branch", [], 2, null],
            ["soft deleted", [{ ...eligible(2), deletedAt: new Date("2026-01-01T00:00:00.000Z") }], 2, null],
            ["unavailable", [{ ...eligible(2), openToNextWork: false }], 2, null],
            ["missing", [], 999, null],
            ["wrong branch secondary", [eligible(2), { ...eligible(3), branchId: "branch-b" }], 2, 3],
            ["soft deleted secondary", [eligible(2), { ...eligible(3), deletedAt: new Date("2026-01-01T00:00:00.000Z") }], 2, 3],
            ["unavailable secondary", [eligible(2), { ...eligible(3), openToNextWork: false }], 2, 3],
            ["missing secondary", [eligible(2)], 2, 999],
            ["same employee in both roles", [eligible(2)], 2, 2],
        ];

        const expectNoAssignmentResidue = () => {
            expect(prismaService.employee_schedule.update).not.toHaveBeenCalled();
            expect(prismaService.employee_schedule.create).not.toHaveBeenCalled();
            expect(prismaService.client.updateMany).not.toHaveBeenCalled();
            expect(createClientUsecase.execute).not.toHaveBeenCalled();
            expect(createClientUsecase.executeWithInitialSchedule).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistClientIntent).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.persistScheduleIntent).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.fulfillClientIntent).not.toHaveBeenCalled();
            expect(messageAutomationIntentService.fulfillScheduleIntent).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(triggerService.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.revoke).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
        };

        it.each(invalidCases)(
            "refuses %s during client assignment without writes or side effects",
            async (label, employees, primaryEmployeeId, secondaryEmployeeId) => {
                prismaService.employee.findMany.mockResolvedValue(employees);

                const creation = service.create(branchId, {
                    name: "Invalid Assignment",
                    primaryEmployeeId,
                    secondaryEmployeeId,
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                });
                if (label.includes("unavailable")) {
                    await expect(creation).rejects.toBeInstanceOf(ConflictException);
                } else {
                    await expect(creation).rejects.toBeInstanceOf(BadRequestException);
                }

                expectNoAssignmentResidue();
            },
        );

        it.each(invalidCases)(
            "refuses %s during client reassignment before replacing the current schedule",
            async (_label, employees, primaryEmployeeId, secondaryEmployeeId) => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.employee_schedule.findFirst.mockResolvedValue({
                    id: 10,
                    clientId: existingClient.id,
                    primaryEmployeeId: 1,
                    secondaryEmployeeId: null,
                });
                prismaService.employee.findMany.mockResolvedValue(employees);

                await expect(service.update(branchId, existingClient.id, {
                    primaryEmployeeId,
                    secondaryEmployeeId,
                })).rejects.toBeInstanceOf(BadRequestException);

                expectNoAssignmentResidue();
            },
        );

        it.each(invalidCases)(
            "refuses %s during replacement before changing client status",
            async (_label, employees, primaryEmployeeId, secondaryEmployeeId) => {
                const existingClient = createClientEntity();
                findClientByIdUsecase.execute.mockResolvedValue(existingClient);
                prismaService.employee.findMany.mockResolvedValue(employees);

                await expect(service.requestReplacement(
                    branchId,
                    existingClient.id,
                    primaryEmployeeId,
                    secondaryEmployeeId,
                )).rejects.toBeInstanceOf(BadRequestException);

                expectNoAssignmentResidue();
            },
        );
    });

    // ============================================
    // completeReplacement
    // ============================================
    describe("completeReplacement", () => {
        describe("given client in replacement_requested status", () => {
            it("should compute and restore status based on dates", async () => {
                // Arrange
                const mockClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000",
                    new Date("2024-01-01"), // start date in the past
                    new Date("2025-12-31"), // end date in the future
                    false, true, "900101", "replacement_requested", false, null,
                    null, null, null, null, false, null, undefined, new Date("2024-01-01")
                );
                const completedClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000",
                    new Date("2024-01-01"), new Date("2025-12-31"),
                    false, true, "900101", "active", false, null
                );
                findClientByIdUsecase.execute.mockResolvedValue(mockClient);
                updateClientUsecase.execute.mockResolvedValue(completedClient);
                clientRepository.findByIdForUpdate.mockResolvedValue(mockClient);

                // Act
                await service.completeReplacement(branchId, 1);

                // Assert
                expect(findClientByIdUsecase.execute).toHaveBeenCalledWith(branchId, 1);
                // Should compute status (active since we're between start and end dates)
                expect(updateClientUsecase.execute).toHaveBeenCalledWith(branchId, 1, {
                    serviceStatus: expect.stringMatching(/active|waiting|completed/),
                }, expect.anything(), KR_BUILTIN_CALENDAR);
            });
        });

        describe("given client not in replacement_requested status", () => {
            it("should refuse with a 409 problem and leave the client untouched", async () => {
                // Arrange
                const mockClient = new ClientEntity(
                    1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                    "100000", "50000", "50000",
                    new Date("2024-01-01"), new Date("2025-12-31"),
                    false, true, "900101", "active", false, null // Not in replacement_requested
                );
                findClientByIdUsecase.execute.mockResolvedValue(mockClient);
                updateClientUsecase.execute.mockResolvedValue(mockClient);
                clientRepository.findByIdForUpdate.mockResolvedValue(mockClient);

                // Act
                await expect(service.completeReplacement(branchId, 1)).rejects.toMatchObject({
                    status: 409,
                    response: expect.objectContaining({ code: "REQUEST_CONFLICT", outcome: "NOT_APPLIED" }),
                });
                expect(updateClientUsecase.execute).not.toHaveBeenCalled();
                expect(serviceRecordLifecycleService.ensureAllForClient).not.toHaveBeenCalled();
            });
        });

        describe("given a confirmed client whose stored 예약 전 is stale during completeReplacement", () => {
            const futureStart = new Date("2026-11-02T00:00:00.000Z");
            const futureEnd = new Date("2026-11-30T00:00:00.000Z");

            const arrange = (beforeStatus: string) => {
                const beforeClient = Object.assign(createClientEntity(), {
                    serviceStatus: beforeStatus,
                    startDate: futureStart,
                    endDate: futureEnd,
                });
                const afterClient = Object.assign(createClientEntity(), {
                    serviceStatus: "waiting",
                    startDate: futureStart,
                    endDate: futureEnd,
                });
                findClientByIdUsecase.execute.mockResolvedValue(beforeClient);
                clientRepository.findByIdForUpdate.mockResolvedValue(beforeClient);
                updateClientUsecase.execute.mockResolvedValue(afterClient);
                prismaService.employee_schedule.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
                    where["terminatedAt"] === null ? [{ id: 7 }] : []);
                return { afterClient };
            };

            it("does not schedule a link merely because the stored status was 예약 전", async () => {
                arrange("pre_booking");

                await expect(service.completeReplacement(branchId, 1)).rejects.toBeInstanceOf(ConflictException);

                expect(prismaService.employee_schedule.findMany).not.toHaveBeenCalledWith(
                    expect.objectContaining({ where: expect.objectContaining({ terminatedAt: null }) }),
                );
                expect(updateClientUsecase.execute).not.toHaveBeenCalled();
                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            });

            it("does not schedule when the client was not stored as 예약 전 (replacement_requested)", async () => {
                arrange("replacement_requested");

                await service.completeReplacement(branchId, 1);

                expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            });

            it("still resolves without attempting a link for the already-confirmed dated client", async () => {
                const { afterClient } = arrange("replacement_requested");
                serviceRecordLinkService.scheduleForServiceStart.mockRejectedValueOnce(new Error("sms unavailable"));
                const logError = jest.spyOn((service as unknown as { logger: { error: (message: string) => void } }).logger, "error")
                    .mockImplementation(() => undefined);

                await expect(service.completeReplacement(branchId, 1)).resolves.toBe(afterClient);

                expect(logError).not.toHaveBeenCalled();
            });

            it("refuses when the locked row has left replacement_requested after the preflight read", async () => {
                arrange("replacement_requested");
                clientRepository.findByIdForUpdate.mockResolvedValue(Object.assign(createClientEntity(), {
                    serviceStatus: "terminated",
                }));

                await expect(service.completeReplacement(branchId, 1)).rejects.toBeInstanceOf(ConflictException);

                expect(updateClientUsecase.execute).not.toHaveBeenCalled();
            });
        });

        describe("given non-existent client", () => {
            it("should throw NotFoundException", async () => {
                // Arrange
                findClientByIdUsecase.execute.mockResolvedValue(null);

                // Act & Assert
                const error = await service.completeReplacement(branchId, 999).catch((cause: unknown) => cause);
                expect(error).toBeInstanceOf(NotFoundException);
                expect((error as NotFoundException).getResponse()).toMatchObject({
                    code: "RESOURCE_NOT_FOUND",
                });
            });
        });
    });

    // ============================================
    // findAllPaginated
    // ============================================
    describe("findAllPaginated", () => {
        it("should return paginated results with employee info", async () => {
            // Arrange
            const mockClients = [createClientEntity()];
            const paginatedResult = {
                data: mockClients,
                recordCompletion: new Map(),
                total: 1,
                page: 1,
                limit: 10,
                totalPages: 1,
            };
            listClientsPaginatedUsecase.execute.mockResolvedValue(paginatedResult);

            // Act
            const result = await service.findAllPaginated(branchId, 1, 10, "Test");

            // Assert
            expect(listClientsPaginatedUsecase.execute).toHaveBeenCalledWith(branchId, 1, 10, "Test", undefined, expect.any(Date));
            expect(result.data).toHaveLength(1);
            expect(result.data[0]?.servicePeriodMismatch).toBe(false);
            expect(result.total).toBe(1);
            expect(result.page).toBe(1);
            expect(result.totalPages).toBe(1);
        });

        it("passes the selected client tab through to the paginated use case", async () => {
            const paginatedResult = {
                data: [createClientEntity()],
                recordCompletion: new Map(),
                total: 1,
                page: 1,
                limit: 10,
                totalPages: 1,
            };
            listClientsPaginatedUsecase.execute.mockResolvedValue(paginatedResult);

            await service.findAllPaginated(branchId, 1, 10, "Kim", "active");

            expect(listClientsPaginatedUsecase.execute).toHaveBeenCalledWith(
                branchId,
                1,
                10,
                "Kim",
                "active",
                expect.any(Date),
            );
        });

        it("should handle empty search results", async () => {
            // Arrange
            const paginatedResult = {
                data: [],
                recordCompletion: new Map(),
                total: 0,
                page: 1,
                limit: 10,
                totalPages: 0,
            };
            listClientsPaginatedUsecase.execute.mockResolvedValue(paginatedResult);

            // Act
            const result = await service.findAllPaginated(branchId, 1, 10, "NonExistent");

            // Assert
            expect(result.data).toHaveLength(0);
            expect(result.total).toBe(0);
        });
    });

    describe("getListSummary", () => {
        it("returns the branch-scoped summary from the repository", async () => {
            const summary = {
                total: 2,
                byTab: {
                    all: 2,
                    pre_booking: 0,
                    waiting: 0,
                    replacement_requested: 0,
                    active: 1,
                    completed: 1,
                    terminated: 0,
                },
                dueDate: { thisMonth: 1, nextMonth: 0 },
                serviceEnd: { count: 1, from: "2026-09-28", to: "2026-10-01" },
            };
            (clientRepository.getListSummary as jest.Mock).mockResolvedValue(summary);

            await expect(service.getListSummary(branchId, "Kim")).resolves.toEqual(summary);
            expect(clientRepository.getListSummary).toHaveBeenCalledWith(branchId, "Kim");
        });
    });

    describe("getStats", () => {
        it("counts review-needed state from each client's latest contract instead of the pinned eDocId", async () => {
            prismaService.client.count.mockResolvedValue(0);
            prismaService.client.findMany.mockResolvedValue([{ id: 1 }]);
            prismaService.eformsign_doc.findMany.mockResolvedValue([
                {
                    clientId: 1,
                    documentId: "latest-contract",
                    statusType: "070",
                    stepType: "06",
                    stepName: "제공기관 확인",
                    detailPayload: null,
                    permanentPurgeRequestedAt: null,
                    documentKind: "contract",
                    serviceRecordCaseId: null,
                    templateId: null,
                },
            ]);

            const result = await service.getStats(branchId);

            expect(result.contractsPendingSignature).toBe(1);
        });

        describe("voided (계약 파기) newest contract in the dashboard counts", () => {
            const doc = (overrides: Record<string, unknown> = {}) => ({
                clientId: 1,
                documentId: "doc-1",
                statusType: "070",
                stepType: "06",
                stepName: "제공기관 확인",
                detailPayload: null,
                permanentPurgeRequestedAt: null,
                voidedAt: null,
                documentKind: "contract",
                serviceRecordCaseId: null,
                templateId: null,
                ...overrides,
            });
            const seedStats = (docs: Record<string, unknown>[]) => {
                prismaService.client.count.mockResolvedValue(0);
                prismaService.client.findMany.mockResolvedValue([{
                    id: 1,
                    bookingConfirmedAt: new Date("2026-01-01"),
                    eDocId: "doc-1",
                    serviceStatus: "waiting",
                    startDate: new Date("2026-03-20T00:00:00.000Z"),
                    endDate: new Date("2026-04-04T00:00:00.000Z"),
                }]);
                prismaService.eformsign_doc.findMany.mockResolvedValue(docs);
            };

            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it("counts a voided newest document as not sent and never as awaiting review, even with an older signed one", async () => {
                seedStats([
                    doc({ documentId: "newest-voided", voidedAt: new Date("2026-03-10T00:00:00.000Z") }),
                    doc({ documentId: "older-signed", statusType: "003" }),
                ]);

                const stats = await service.getStats(branchId);

                expect(stats.contractsNotSent).toBe(1);
                expect(stats.contractsPendingSignature).toBe(0);
            });

            it("control: the same newest document without a void is sent and counts as awaiting review", async () => {
                seedStats([doc({ documentId: "newest" })]);

                const stats = await service.getStats(branchId);

                expect(stats.contractsNotSent).toBe(0);
                expect(stats.contractsPendingSignature).toBe(1);
            });
        });

        // contractsNotSent must equal the number of clients whose list row carries the
        // "발송 필요" badge: effective service status, latest-contract lookup, send window.
        describe("contractsNotSent (계약서 발송 필요)", () => {
            type StoredClient = {
                id: number;
                bookingConfirmedAt: Date | null;
                eDocId: string | null;
                serviceStatus: string | null;
                startDate: Date;
                endDate: Date;
            };
            const storedClient = (overrides: Partial<StoredClient> = {}): StoredClient => ({
                id: 1,
                bookingConfirmedAt: new Date("2026-01-01"),
                eDocId: null,
                serviceStatus: "waiting",
                startDate: new Date("2026-03-20T00:00:00.000Z"),
                endDate: new Date("2026-04-04T00:00:00.000Z"),
                ...overrides,
            });
            const contractDoc = (overrides: Record<string, unknown> = {}) => ({
                clientId: 1,
                documentId: "doc-1",
                statusType: "060",
                stepType: "02",
                stepName: "이용자 서명",
                detailPayload: null,
                permanentPurgeRequestedAt: null,
                documentKind: "contract",
                serviceRecordCaseId: null,
                templateId: null,
                ...overrides,
            });

            const seed = (clients: StoredClient[], docs: Record<string, unknown>[]) => {
                // A tiny stand-in for the database so the legacy stored-status count query
                // (eDocId IS NULL AND service_status = waiting) behaves like the real one.
                prismaService.client.count.mockImplementation(async ({ where }: { where: { eDocId?: string | null; serviceStatus?: string } }) =>
                    clients.filter((client) =>
                        (where.eDocId === undefined || client.eDocId === where.eDocId)
                        && (where.serviceStatus === undefined || client.serviceStatus === where.serviceStatus),
                    ).length);
                prismaService.client.findMany.mockResolvedValue(clients);
                prismaService.eformsign_doc.findMany.mockResolvedValue(docs);
            };

            beforeEach(() => {
                jest.useFakeTimers();
                jest.setSystemTime(new Date("2026-03-17T09:00:00.000Z"));
            });

            afterEach(() => {
                jest.useRealTimers();
            });

            it("counts a client whose only contract expired even though eDocId still points at it", async () => {
                seed(
                    [storedClient({ eDocId: "doc-1" })],
                    [contractDoc({ statusType: "080" })],
                );

                expect((await service.getStats(branchId)).contractsNotSent).toBe(1);
            });

            it("does not count a client with a live contract that is linked only by clientId", async () => {
                seed(
                    [storedClient({ eDocId: null })],
                    [contractDoc({ statusType: "060" })],
                );

                expect((await service.getStats(branchId)).contractsNotSent).toBe(0);
            });

            it("does not count a client whose latest contract is completed or under provider review", async () => {
                seed(
                    [storedClient({ id: 1 }), storedClient({ id: 2 })],
                    [
                        contractDoc({ clientId: 1, documentId: "doc-1", statusType: "050", stepType: "05", stepName: "완료" }),
                        contractDoc({ clientId: 2, documentId: "doc-2", statusType: "070", stepType: "06", stepName: "제공기관 확인" }),
                    ],
                );

                expect((await service.getStats(branchId)).contractsNotSent).toBe(0);
            });

            it.each(["040", "045", "041"])(
                "does not count a client whose latest contract is %s (revoke requested / refused revoke)",
                async (statusType) => {
                    seed(
                        [storedClient({ eDocId: "doc-1" })],
                        [contractDoc({ statusType })],
                    );

                    expect((await service.getStats(branchId)).contractsNotSent).toBe(0);
                },
            );

            it.each(["042", "090"])("counts a client whose latest contract is %s (revoked)", async (statusType) => {
                seed(
                    [storedClient({ eDocId: "doc-1" })],
                    [contractDoc({ statusType })],
                );

                expect((await service.getStats(branchId)).contractsNotSent).toBe(1);
            });

            it("counts a client with no contract at all", async () => {
                seed([storedClient()], []);

                expect((await service.getStats(branchId)).contractsNotSent).toBe(1);
            });

            it("counts a client whose latest contract was deleted or purged", async () => {
                seed(
                    [storedClient({ id: 1 }), storedClient({ id: 2 })],
                    [
                        contractDoc({ clientId: 1, documentId: "doc-1", statusType: "049" }),
                        contractDoc({ clientId: 2, documentId: "doc-2", statusType: "003", permanentPurgeRequestedAt: new Date("2026-03-01T00:00:00.000Z") }),
                    ],
                );

                expect((await service.getStats(branchId)).contractsNotSent).toBe(2);
            });

            it("uses the effective service status, not the stored one", async () => {
                // Stored "active" but the start date is still ahead: the list shows it as waiting.
                seed([storedClient({ serviceStatus: "active" })], []);
                expect((await service.getStats(branchId)).contractsNotSent).toBe(1);

                // Stored "waiting" but the service already ended: the list shows it as completed.
                seed(
                    [storedClient({
                        serviceStatus: "waiting",
                        startDate: new Date("2026-02-01T00:00:00.000Z"),
                        endDate: new Date("2026-03-01T00:00:00.000Z"),
                    })],
                    [],
                );
                expect((await service.getStats(branchId)).contractsNotSent).toBe(0);
            });

            it("only counts clients inside the business-day send window", async () => {
                // 2026-03-30 is more than six business days after 2026-03-17.
                seed([storedClient({ startDate: new Date("2026-03-30T00:00:00.000Z") })], []);

                expect((await service.getStats(branchId)).contractsNotSent).toBe(0);
            });
        });
    });

    // ============================================
    // Service status computation tests
    // ============================================
    describe("service status computation", () => {
        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(new Date("2026-10-01T00:00:00.000Z"));
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const createStatusClient = (
            storedStatus: string | null,
            startDate: string | null,
            endDate: string | null,
        ): ClientEntity => {
            const client = createClientEntity();
            client.serviceStatus = storedStatus;
            if (storedStatus === "pre_booking") Object.assign(client, { bookingConfirmedAt: null });
            client.startDate = startDate ? new Date(`${startDate}T00:00:00.000Z`) : null;
            client.endDate = endDate ? new Date(`${endDate}T00:00:00.000Z`) : null;
            return client;
        };

        it.each([
            {
                label: "missing dates",
                storedStatus: null,
                startDate: null,
                endDate: null,
                effectiveStatus: "pre_booking",
                badgeStatus: "preBooking",
            },
            {
                label: "start date after today",
                storedStatus: "active",
                startDate: "2026-10-02",
                endDate: "2026-10-03",
                effectiveStatus: "waiting",
                badgeStatus: "pending",
            },
            {
                label: "start date equal to today and end date equal to today",
                storedStatus: "waiting",
                startDate: "2026-10-01",
                endDate: "2026-10-01",
                effectiveStatus: "active",
                badgeStatus: "active",
            },
            {
                label: "end date before today despite stored active status",
                storedStatus: "active",
                startDate: "2026-09-01",
                endDate: "2026-09-30",
                effectiveStatus: "completed",
                badgeStatus: "completed",
            },
            {
                label: "manual pre-booking status",
                storedStatus: "pre_booking",
                startDate: "2026-09-01",
                endDate: "2026-09-30",
                effectiveStatus: "pre_booking",
                badgeStatus: "preBooking",
            },
            {
                label: "manual terminated status",
                storedStatus: "terminated",
                startDate: "2026-10-02",
                endDate: "2026-10-03",
                effectiveStatus: "terminated",
                badgeStatus: "terminated",
            },
            {
                label: "manual replacement requested status",
                storedStatus: "replacement_requested",
                startDate: "2026-09-01",
                endDate: "2026-09-30",
                effectiveStatus: "replacement_requested",
                badgeStatus: "terminated",
            },
        ])("uses the effective Korea date status for $label", async ({
            storedStatus,
            startDate,
            endDate,
            effectiveStatus,
            badgeStatus,
        }) => {
            listClientsUsecase.execute.mockResolvedValue([
                createStatusClient(storedStatus, startDate, endDate),
            ]);

            const [result] = await service.findAll(branchId);

            expect(result?.serviceStatus).toBe(effectiveStatus);
            expect(result?.badges).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: "service_status", status: badgeStatus }),
            ]));
            if (effectiveStatus === "completed" || effectiveStatus === "terminated" || effectiveStatus === "pre_booking") {
                expect(result?.actionRequired).toBeNull();
            }
            if (effectiveStatus === "replacement_requested") {
                expect(result?.actionRequired).toEqual({ reason: "교체 요청", priority: 1 });
            }
        });

        it("should attach computed service status to clients", async () => {
            // Arrange
            // Create client with dates that would result in 'active' status
            const futureEndDate = new Date();
            futureEndDate.setMonth(futureEndDate.getMonth() + 1);
            const pastStartDate = new Date();
            pastStartDate.setMonth(pastStartDate.getMonth() - 1);

            const mockClient = new ClientEntity(
                1, "Test Client", "Test Address", "010-1234-5678", "A형", 15,
                "100000", "50000", "50000",
                pastStartDate, futureEndDate,
                false, true, "900101", "waiting", // Stored as waiting
                false, null,
                null, null, null, null, false, null, undefined, new Date("2024-01-01")
            );
            listClientsUsecase.execute.mockResolvedValue([mockClient]);
            // Mock the prismaService.client.update for background update
            prismaService.client = { update: jest.fn().mockResolvedValue({}) } as unknown as typeof prismaService.client;

            // Act
            const result = await service.findAll(branchId);

            // Assert
            // Should return computed status, not stored status
            expect(result).toHaveLength(1);
            expect(result[0]?.serviceStatus).toBe("active");
        });
    });
});

/** Real ordinary caller and caregiver controls; only persistence/config/provider boundaries are synthetic. */
describe("ClientService ordinary caregiver authority successors", () => {
    beforeEach(() => jest.useFakeTimers({ now: new Date("2026-11-05T00:00:00.000Z") }));
    afterEach(() => jest.useRealTimers());
    const uuid = (n: number) => `88000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const branchId = uuid(1);
    const digest = "a".repeat(64);
    type Row = { id: string; branchId: string | null; dedupeKey: string; payload: unknown; status?: unknown; claimToken?: unknown; [key: string]: unknown };

    async function fixture(event: "START" | "END" = "START", decision: "allow" | "deny" | "noSend" | "empty-review" = "allow") {
        const client = { id: 7, branchId, name: "변경 전 고객", phone: "01000000007", createdAt: new Date("2026-10-01T00:00:00Z"), deletedAt: null,
            serviceStatus: "waiting", startDate: new Date("2026-12-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z"), bookingConfirmedAt: new Date("2026-10-02T00:00:00Z"),
            type: null, duration: 1, voucherClient: false, allowSaturdayService: false, allowSundayService: false, allowHolidayService: false };
        const schedule = { id: 91, incarnationId: uuid(2), branchId, clientId: 7, replaced: false, terminatedAt: null,
            startDate: new Date("2026-11-10T00:00:00Z"), endDate: new Date("2026-11-20T00:00:00Z"), primaryEmployeeId: 11, secondaryEmployeeId: null,
            primaryEmployee: { id: 11, branchId, name: "합성 주", phone: "01000000011", deletedAt: null, smsAutomationEnabled: true }, secondaryEmployee: null };
        const branch = { id: branchId, name: "합성 지점", systemTemplateSnapshot: null };
        const rule = MessageTriggerRuleEntity.create({ branchId, name: "배정 안내", groupId: uuid(3), isActive: true,
            eventType: event === "START" ? MessageTriggerEventType.SERVICE_START : MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.SAME_DAY, offsetDays: 0, sendTime: "10:30", recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: event === "START" ? MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE : MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE });
        Object.assign(rule, { id: uuid(4) });
        const rows: Row[] = [];
        let inTransaction = false;
        const database = {
            client: {
                findFirst: jest.fn(async () => client), findUnique: jest.fn(async () => client),
                updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    expect(inTransaction).toBe(true);
                    Object.assign(client, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)));
                    return { count: 1 };
                }),
            },
            branch: { findUnique: jest.fn(async () => branch) },
            employee_schedule: { findMany: jest.fn<Promise<(typeof schedule)[]>, [query?: { take?: number }]>().mockResolvedValue([schedule]), findFirst: jest.fn(async () => schedule) },
            eformsign_doc: { findMany: jest.fn(async () => []) },
            service_record_case: { findMany: jest.fn(async () => []) },
            $executeRaw: jest.fn(async () => 1),
            $transaction: jest.fn(async <T,>(work: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
                expect(inTransaction).toBe(false);
                const beforeClient = structuredClone(client);
                const beforeRows = structuredClone(rows);
                inTransaction = true;
                try { return await work(database as never); }
                catch (error) { Object.assign(client, beforeClient); rows.splice(0, rows.length, ...beforeRows); throw error; }
                finally { inTransaction = false; }
            }),
            message_trigger_job: {
                findMany: jest.fn(async ({ where }: { where: { dedupeKey?: { startsWith: string }; id?: { in: string[] } } }) =>
                    rows.filter((row) => !where.dedupeKey || row.dedupeKey.startsWith(where.dedupeKey.startsWith))
                        .filter((row) => !where.id || where.id.in.includes(row.id))),
                findFirst: jest.fn(async ({ where }: { where: { id: string; branchId?: string; status?: string; claimToken?: string } }) =>
                    rows.find((row) => row.id === where.id && (!where.branchId || row.branchId === where.branchId)
                        && (!where.status || row.status === where.status) && (!where.claimToken || row.claimToken === where.claimToken)) ?? null),
                create: jest.fn(async ({ data }: { data: Row }) => {
                    expect(inTransaction).toBe(true);
                    const row = { sentAt: null, ...structuredClone(data) }; rows.push(row); return row;
                }),
                updateMany: jest.fn(async ({ where, data }: { where: { id: string; branchId: string; status?: string; claimToken?: string | null }; data: Record<string, unknown> }) => {
                    const row = rows.find((entry) => entry.id === where.id && entry.branchId === where.branchId
                        && (!where.status || entry.status === where.status) && (where.claimToken === undefined || entry.claimToken === where.claimToken));
                    if (!row) return { count: 0 };
                    Object.assign(row, structuredClone(data)); return { count: 1 };
                }),
            },
        };
        const sources = new ClientAutomationSourceReader(database as never, {} as never, {} as never, {} as never);
        const settings = { status: "available" as const, rules: [rule], defaultsPresent: true, dispatchEnabled: true, senderApproved: true,
            senderApprovedAt: null, pastTriggerEnabled: true, pastTriggerConfig: { sendIntervalMinutes: 1, ruleOrder: [] } };
        // Keep unrelated legacy-source/config boundaries bounded. The caregiver SourceReader method itself is real.
        jest.spyOn(sources, "readClientAutomationSettings").mockResolvedValue(settings);
        jest.spyOn(sources, "readClientAutomationSource").mockImplementation(async () => ({ ...client, serviceEndNoticeSentAt: null, serviceRecordIncomplete: false, area: null }));
        jest.spyOn(sources, "readClientAutomationSchedules").mockResolvedValue([]);
        jest.spyOn(sources, "readClientAutomationServiceRecordLinks").mockResolvedValue([]);
        const templates = new CaregiverTemplateResolverService(database as never);
        const resolver = new MessageTriggerRecipientResolverService(sources, templates, { findGroup: async () => ({ id: uuid(3), version: 1 }) } as never);
        const lock = new MessageAutomationBranchLockService(database as never);
        const records = new AgentAutomationRecordStoreService(lock);
        const sender = { read: () => ({ availability: "available", identityDigest: digest }) };
        const authority = new AgentAutomationJobAuthorityService(new AgentAutomationAuthorityService(records), sources, sender as never, undefined, resolver);
        const gate = new AgentAutomationDeliveryGateService(database as never, lock, authority);
        const logs = createSmsProviderAttemptFixture();
        const provider = { sendSms: jest.fn(async (request: { receiver: string }) => {
            expect(logs.rows).toEqual([expect.objectContaining({ providerAcceptanceState: "started" })]);
            return { response: { result_code: 1, message: "성공", msg_id: 9876, success_cnt: 1, error_cnt: 0 }, request };
        }) };
        const delivery = new SmsTriggerDeliveryService(provider as never, {} as never, logs,
            new SmsProviderAcceptanceService(logs), undefined, gate, undefined,
            { getMessageAutomationPolicyConfig: async () => ({ configuration: defaultMessageAutomationPolicy() }) } as never, templates);
        const impact = new ClientAutomationImpactService(sources, delivery, sender as never,
            { findForClientAutomationReview: async () => rows.filter((row) => row.id === uuid(12)).map((row) => ({ ...row, canceledByUser: false })) } as never, undefined, resolver);
        const resolve = async () => (await resolver.resolve(branchId, 7, [rule], database as never)).recipients[0]!.recipe!;
        const recipe = await resolve();
        const subject = { kind: "client" as const, clientId: 7,
            clientIdentity: agentBindingHash({ version: 1, resource: "client", id: 7, createdAt: client.createdAt.toISOString() }) };
        const effect = describeCaregiverMessageEffect({ branchId, subject, rule, recipe, change: "refresh",
            snapshot: await delivery.resolveCanonicalDeliverySnapshot(MessageTriggerJobEntity.create(recipe)),
            policy: { dispatchEnabled: true, senderApproved: true, senderIdentityDigest: digest, senderApprovedAt: null,
                pastTriggerEnabled: true, pastTriggerConfig: settings.pastTriggerConfig } });
        if (!effect) throw new Error("Synthetic caregiver source did not produce an effect");
        const scope: AgentAutomationScope = { branchId, clientId: 7, clientIdentity: subject.clientIdentity, kind: "caregiver-service", ruleId: rule.id,
            scheduleId: 91, scheduleIdentity: agentAutomationScheduleIdentity(schedule.incarnationId), recipientType: "primary-employee" };
        const origin = { kind: "task" as const, userId: uuid(5), actionId: uuid(6), taskId: uuid(7), taskRevision: 2, consentEventId: uuid(8) };
        const recordedAt = "2026-11-01T00:00:00.000Z";
        const coverage: AgentAutomationCoverage = { kind: "coverage", version: 1, id: uuid(9), scope: agentAutomationCoverageScope(scope), sequence: 1,
            previousId: null, origin, mutationDigest: digest, grandfatheredScopes: [], recordedAt, recordDigest: "" };
        coverage.recordDigest = agentAutomationCoverageRecordDigest(coverage);
        const reviewed: AgentAutomationAuthority = { version: 1, id: uuid(10), scope, sequence: 1, previousId: null, origin,
            decision: decision === "deny" || decision === "noSend" ? "deny" : "allow", noSend: decision === "noSend", effects: [effect], scopeEffectDigest: agentAutomationEffectDigest([effect]),
            reviewedEffectDigest: agentAutomationEffectDigest([effect]), reviewedPolicyDigest: effect.policyDigest, recordedAt, recordDigest: "" };
        reviewed.recordDigest = agentAutomationRecordDigest(reviewed);
        const authorities = decision === "empty-review" ? [] : [reviewed];
        for (const record of [coverage, ...authorities]) {
            const terminal = createAgentAutomationTerminalRecord(record, { version: 1, kind: "task", actionId: uuid(6), userId: uuid(5), taskId: uuid(7),
                taskRevision: 2, questionRef: uuid(11), inputHash: digest, capability: "clients.update", resourceId: 7, receiptDigest: digest, recordedAt });
            rows.push({ id: record.id, branchId, ruleId: "system:message_automation_intent", dedupeKey: agentAutomationRecordKey(record), status: "canceled",
                cancelReason: "agent_automation_authority_record", canceledAt: new Date(recordedAt), scheduledFor: new Date(recordedAt), sentAt: null, clientId: null,
                employeeScheduleId: null, recipientPhone: null, recipientType: "CLIENT", templateKey: "CLIENT_GREETING", nextAttemptAt: null, attempts: 0,
                claimToken: null, canceledByUser: false, payload: { agentAutomationRecord: terminal } });
        }
        const reference = agentAutomationTaskCommitReference({ actionId: uuid(6), taskId: uuid(7), taskRevision: 2, batch: { authorities, coverages: [coverage] } });
        const job = MessageTriggerJobEntity.create({ ...recipe, payload: { ...recipe.payload, taskAutomationReference: reference } });
        Object.assign(job, { id: uuid(12) }); rows.push({ ...job });
        const storeJob = () => { rows.splice(rows.findIndex((row) => row.id === job.id), 1, { ...structuredClone(job) }); };
        const render = (candidate: MessageTriggerJobEntity, transaction: Prisma.TransactionClient) => delivery.resolveCanonicalDeliverySnapshot(candidate, transaction);
        const check = () => authority.checkAutomaticJob(database as never, job, "materialize", render);
        const refresh = async () => { Object.assign(job, await resolve()); storeJob(); };
        const service = new ClientService(undefined as never, { execute: async () => client } as never, undefined as never, undefined as never,
            undefined as never, undefined as never, database as never, { findByPhone: async () => null } as never, undefined as never, undefined as never, undefined as never,
            { forBranch: async () => branchCalendar2026([]) } as never, undefined, undefined, undefined, undefined, undefined, impact, records, lock);
        const append = jest.spyOn(records, "appendOrdinarySuccessors");
        return { client, schedule, rows, database, sources, records, authority, gate, delivery, provider, logs, impact, service, job, reference, check, refresh, render, storeJob, append };
    }

    it.each(["START", "END"] as const)("keeps reviewed %s authority through the real ordinary caller and sends the refreshed literal body once", async (event) => {
        const f = await fixture(event);
        expect((await f.check()).status).toBe("allowed");
        const beforeRows = structuredClone(f.rows);
        const planned = await f.impact.planClientWrite(branchId, { kind: "update", clientId: 7, values: { name: "변경 후 고객" } });
        expect(planned).toMatchObject({ availability: "available", complete: true, effects: [{ kind: "caregiver-service", change: "refresh", scheduleId: 91 }] });
        await f.service.update(branchId, 7, { name: "변경 후 고객" });
        expect(f.client.name).toBe("변경 후 고객");
        expect(f.append).toHaveBeenCalledTimes(1);
        expect(f.append).toHaveBeenCalledWith(f.database, expect.objectContaining({ branchId, clientId: 7, operation: "client-write", effects: planned.effects }));
        expect(f.database.$transaction).toHaveBeenCalledTimes(1);
        expect(f.database.message_trigger_job.create).toHaveBeenCalledTimes(1);
        const successor = f.database.message_trigger_job.create.mock.calls[0]![0].data;
        expect(successor.payload).toMatchObject({ agentAutomationRecord: { record: { sequence: 2, previousId: uuid(10), decision: "allow", noSend: false,
            scope: { kind: "caregiver-service", ruleId: uuid(4), scheduleId: 91, recipientType: "primary-employee" },
            origin: { kind: "ordinary", operation: "client-write", mutationId: f.append.mock.calls[0]![1].mutationId } },
            commit: { kind: "ordinary", operation: "client-write", mutationId: f.append.mock.calls[0]![1].mutationId, resourceId: 7 } } });
        expect(f.rows.slice(0, beforeRows.length)).toEqual(beforeRows);
        await f.refresh();
        expect(f.job.payload).toMatchObject({ caregiverSourceSnapshot: { version: 1, client: { name: "변경 후 고객" }, schedule: { id: 91, incarnationId: uuid(2) } } });
        expect(f.job.scheduledFor.toISOString()).toBe(event === "START" ? "2026-11-10T01:30:00.000Z" : "2026-11-20T01:30:00.000Z");
        // An actual missing persisted successor must fail the same authority path, even with a freshly resolved recipe.
        const index = f.rows.findIndex((row) => row.id === successor.id);
        const [saved] = f.rows.splice(index, 1);
        expect((await f.check()).status).toBe("refused");
        f.rows.splice(index, 0, saved!);
        expect((await f.check()).status).toBe("allowed");
        await f.database.$transaction((tx) => f.gate.bindMaterialization(tx as never, f.job, f.render));
        f.job.markProcessing("claim-ordinary-caregiver"); f.storeJob();
        expect(await f.gate.authorizePreparation(f.job, f.render, async () => ({ kind: "allow" }))).toEqual({ kind: "allow" });
        const preparation = await f.delivery.prepareJob(f.job);
        expect(preparation).not.toBeNull();
        f.storeJob();
        expect(await f.gate.authorizeDispatch(f.job, preparation!, f.render, async (tx) => {
            const updated = await tx.message_trigger_job.updateMany({ where: { id: f.job.id, branchId, status: "processing", claimToken: f.job.claimToken }, data: { status: "dispatching" } });
            return updated.count === 1 ? { kind: "allow" } : { kind: "lost" };
        })).toEqual({ kind: "allow" });
        f.job.status = "dispatching";
        expect(await f.delivery.sendPreparedJob(f.job, preparation!)).toBe(true);
        expect(f.provider.sendSms).toHaveBeenCalledTimes(1);
        expect(f.provider.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: "01000000011", message: event === "START"
            ? "합성 주 관리사님, 변경 후 고객 고객님의 서비스가 2026-11-10에 시작됩니다. 배정 일정과 근무 안내를 확인해 주세요. - 합성 지점"
            : "합성 주 관리사님, 변경 후 고객 고객님의 서비스가 2026-11-20에 종료됩니다. 마무리 안내를 확인해 주세요. - 합성 지점" }));
        const acceptedRows = f.logs.rows;
        expect(acceptedRows).toEqual([expect.objectContaining({
            branchId,
            triggerJobId: f.job.id,
            providerAcceptanceKey: buildSmsProviderAcceptanceKey("automation", `${branchId}:${f.job.id}`),
            providerAcceptanceFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
            providerAcceptanceState: "accepted",
            aligoMid: "9876",
        })]);
        expect(acceptedRows[0]?.providerCallStartedAt?.getTime()).toBe(Date.now());
        await expect(f.delivery.sendPreparedJob(f.job, preparation!)).rejects.toThrow();
        expect(f.provider.sendSms).toHaveBeenCalledTimes(1);
        expect(f.logs.startedCount).toBe(1);
        expect(f.logs.rows).toEqual(acceptedRows);
    });

    it.each(["deny", "noSend"] as const)("preserves task %s and rolls back the ordinary name mutation", async (decision) => {
        const f = await fixture("START", decision);
        expect((await f.check()).status).toBe("refused");
        const beforeRows = structuredClone(f.rows);
        await expect(f.service.update(branchId, 7, { name: "변경 후 고객" })).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(f.client.name).toBe("변경 전 고객");
        expect(f.rows).toEqual(beforeRows);
        expect(f.database.message_trigger_job.create).not.toHaveBeenCalled();
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    it("does not grant a new rule from an empty prior task review", async () => {
        const f = await fixture("START", "empty-review");
        expect((await f.check()).status).toBe("refused");
        const beforeRows = structuredClone(f.rows);
        await f.service.update(branchId, 7, { name: "변경 후 고객" });
        expect(f.append).toHaveBeenCalledTimes(1);
        expect(f.client.name).toBe("변경 후 고객");
        expect(f.rows).toEqual(beforeRows);
        expect(f.database.message_trigger_job.create).not.toHaveBeenCalled();
        await f.refresh();
        expect((await f.check()).status).toBe("refused");
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    it("rolls back the client write when the same-transaction successor cannot persist", async () => {
        const f = await fixture();
        const beforeRows = structuredClone(f.rows);
        f.database.message_trigger_job.create.mockRejectedValueOnce(new Error("synthetic persistence failure"));
        await expect(f.service.update(branchId, 7, { name: "변경 후 고객" })).rejects.toThrow("synthetic persistence failure");
        expect(f.client.name).toBe("변경 전 고객");
        expect(f.rows).toEqual(beforeRows);
        expect((await f.check()).status).toBe("allowed");
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });

    it.each(["read-failure", "overflow"] as const)("keeps current authority refused after a %s prevents a complete successor plan", async (failure) => {
        const f = await fixture();
        expect((await f.check()).status).toBe("allowed");
        f.database.employee_schedule.findMany.mockImplementation(async (query) => {
            if (query?.take !== 501) return [f.schedule];
            if (failure === "read-failure") throw new Error("synthetic source failure");
            return Array.from({ length: 501 }, (_, index) => ({ ...f.schedule, id: 91 + index }));
        });
        await f.service.update(branchId, 7, { name: "변경 후 고객" });
        expect(f.client.name).toBe("변경 후 고객");
        expect(f.append).not.toHaveBeenCalled();
        expect(f.database.message_trigger_job.create).not.toHaveBeenCalled();
        f.database.employee_schedule.findMany.mockResolvedValue([f.schedule]);
        await f.refresh();
        expect((await f.check()).status).toBe("refused");
        expect(f.provider.sendSms).not.toHaveBeenCalled();
    });
});


describe("client update start-date confirmation request", () => {
    it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as const)("accepts %s on update and forwards the tenant actor", async (mode) => {
        const dto = plainToInstance(UpdateClientDto, { startDateChangeMode: mode });
        await expect(validate(dto)).resolves.toEqual([]);
        const service = { update: jest.fn() };
        const controller = new ClientController(service as unknown as ClientService);
        controller.update({ branchId: "branch-1", userId: "tenant-user" }, 1, dto);
        expect(service.update).toHaveBeenCalledWith("branch-1", 1, expect.objectContaining({
            startDateChangeMode: mode, actorUserId: "tenant-user",
        }));
    });

    it("rejects unknown modes and keeps the field out of create DTO", async () => {
        const errors = await validate(plainToInstance(UpdateClientDto, { startDateChangeMode: "BYPASS" }));
        expect(errors).toEqual(expect.arrayContaining([expect.objectContaining({ property: "startDateChangeMode" })]));
        const createErrors = await validate(plainToInstance(CreateClientDto, { name: "Client", startDateChangeMode: "MOVE" }), {
            whitelist: true, forbidNonWhitelisted: true,
        });
        expect(createErrors).toEqual(expect.arrayContaining([expect.objectContaining({ property: "startDateChangeMode" })]));
    });
});
