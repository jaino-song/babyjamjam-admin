import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";

import {
    EformsignCredentialBoundary,
    type EformsignProviderCredentials,
} from "application/services/eformsign-credential-boundary.service";
import { EformsignDocReconcileSchedulerService } from "application/services/eformsign-doc-reconcile-scheduler.service";
import { EformsignDocumentMirrorService } from "application/services/eformsign-document-mirror.service";
import { EformsignService } from "application/services/eformsign.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { SchedulerLeaseService } from "application/services/scheduler-lease.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { SystemSettingService } from "application/services/system-setting.service";
import { BackfillEformsignDocsUsecase } from "application/usecases/eformsign-doc/backfill-eformsign-docs.usecase";
import { EFORMSIGN_END_DATE_FIELD_IDS } from "application/usecases/eformsign-doc/eformsign-end-date-field-ids";
import { FetchEformsignDocFromApiUsecase } from "application/usecases/eformsign-doc/fetch-eformsign-doc-from-api.usecase";
import { LinkMirroredEformsignDocByPhoneUsecase } from "application/usecases/eformsign-doc/link-mirrored-eformsign-doc-by-phone.usecase";
import { MirrorUnassignedEformsignDocUsecase } from "application/usecases/eformsign-doc/mirror-unassigned-eformsign-doc.usecase";
import { ReconcileCompletedMirroredEformsignDocUsecase } from "application/usecases/eformsign-doc/reconcile-completed-mirrored-eformsign-doc.usecase";
import { CLIENT_REPOSITORY } from "domain/repositories/client.repository.interface";
import { EFORMSIGN_DOC_REPOSITORY } from "domain/repositories/eformsign-doc.repository.interface";
import {
    EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY,
    type EformsignDocumentMirrorState,
    type IEformsignDocumentMirrorRepository,
    type SaveEformsignDocumentDetailParams,
    type SaveEformsignDocumentFileParams,
} from "domain/repositories/eformsign-document-mirror.repository.interface";
import { EFORMSIGN_CLIENT_REPOSITORY, type EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";
import { SERVICE_STATUS_VALUES } from "domain/value-objects/service-status.vo";
import { PrismaService } from "infrastructure/database/prisma.service";
import { EformsignBackfillAlreadyRunningError, EformsignBackfillLockService } from "infrastructure/locking/eformsign-backfill-lock.service";

import { createClientWriteRecorder, expectNoLoggerWarningsOrErrors } from "../utils/client-write-recorder";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureBackendError: jest.fn(),
    captureServiceRecordError: jest.fn(),
}));

jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

const REQUIRED_EFORMSIGN_CONFIG = new Set([
    "EFORMSIGN_USER_EMAIL",
    "EFORMSIGN_API_URL",
    "EFORMSIGN_DOC_API_URL",
    "EFORMSIGN_API_KEY",
    "EFORMSIGN_PRIVATE_KEY",
    "EFORMSIGN_COMPANY_ID",
    "EFORMSIGN_TEMPLATE_ID",
]);
const reconciliationPrincipal = {
    branchId: "__system__:reconciliation",
    source: "worker" as const,
};

function createConfigService(
    enabled: string | undefined,
    withCredentials = false,
    allowUnlocked = false,
): ConfigService {
    return {
        get: jest.fn((key: string) => {
            if (key === "EFORMSIGN_RECONCILE_ENABLED") {
                return enabled;
            }
            if (key === "EFORMSIGN_RECONCILE_ALLOW_UNLOCKED") {
                return allowUnlocked ? "true" : undefined;
            }
            return withCredentials && REQUIRED_EFORMSIGN_CONFIG.has(key)
                ? `configured-${key}`
                : undefined;
        }),
    } as unknown as ConfigService;
}

function createSummary(overrides: Record<string, number> = {}) {
    return {
        fetched: 0,
        created: 0,
        updated: 0,
        skipped: 0,
        duplicates: 0,
        failed: 0,
        pages: 0,
        byDocumentType: {},
        ...overrides,
    };
}

describe("EformsignDocReconcileSchedulerService", () => {
    let backfill: { execute: jest.Mock };
    let lockService: { isAvailable: jest.Mock; runExclusive: jest.Mock };

    beforeEach(() => {
        backfill = { execute: jest.fn().mockResolvedValue(createSummary()) };
        lockService = {
            isAvailable: jest.fn().mockReturnValue(true),
            runExclusive: jest.fn((work: (lease: { isHeld: () => boolean }) => Promise<unknown>) =>
                work({ isHeld: () => true })),
        };
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    // No default argument: it.each passes undefined deliberately, and a default would
    // silently turn that case into the enabled one.
    function createService(
        enabled: string | undefined,
        withCredentials = false,
        allowUnlocked = false,
        schedulerLease: ReturnType<typeof createSchedulerLeaseMock> = createSchedulerLeaseMock(),
    ) {
        return new EformsignDocReconcileSchedulerService(
            createConfigService(enabled, withCredentials, allowUnlocked),
            backfill as never,
            lockService as never,
            schedulerLease,
        );
    }

    describe("when the feature switch is off", () => {
        // This is the phase where the mirror stops being write-only. Everything stays
        // dormant until an environment opts in, so the step is reversible by config.
        it.each([undefined, "false", "1", "TRUE"])(
            "does nothing with EFORMSIGN_RECONCILE_ENABLED=%s",
            async (value) => {
                const service = createService(value);

                await service.reconcileDocuments();

                expect(backfill.execute).not.toHaveBeenCalled();
                expect(lockService.runExclusive).not.toHaveBeenCalled();
            },
        );
    });

    describe("reconciliation sweep", () => {
        it("runs by default when all eformsign credentials are configured", async () => {
            const service = createService(undefined, true);

            await service.reconcileDocuments();

            expect(lockService.runExclusive).toHaveBeenCalledTimes(1);
            expect(backfill.execute).toHaveBeenCalledTimes(1);
        });

        it("runs under the distributed lock and hands the lease to the sweep", async () => {
            const service = createService("true");

            await service.reconcileDocuments();

            expect(lockService.runExclusive).toHaveBeenCalledTimes(1);
            expect(backfill.execute).toHaveBeenCalledWith(
                expect.objectContaining({ shouldContinue: expect.any(Function) }),
                reconciliationPrincipal,
            );
        });

        it("skips quietly when another sweep already holds the lock", async () => {
            lockService.runExclusive.mockRejectedValue(
                new EformsignBackfillAlreadyRunningError(),
            );
            const service = createService("true");

            await expect(service.reconcileDocuments()).resolves.toBeUndefined();
        });

        it("skips without a lock unless an unlocked run is explicitly approved", async () => {
            lockService.isAvailable.mockReturnValue(false);
            const service = createService("true");
            const warn = jest.spyOn(
                (service as unknown as { logger: { warn: (message: string) => void } }).logger,
                "warn",
            ).mockImplementation(() => undefined);

            await service.reconcileDocuments();
            await service.reconcileDocuments();

            expect(lockService.runExclusive).not.toHaveBeenCalled();
            expect(backfill.execute).not.toHaveBeenCalled();
            expect(warn.mock.calls.filter(([message]) => message.includes("VALKEY_URL")))
                .toHaveLength(1);
        });

        it("sweeps without a lock only under explicit single-replica approval", async () => {
            lockService.isAvailable.mockReturnValue(false);
            const service = createService("true", false, true);
            const warn = jest.spyOn(
                (service as unknown as { logger: { warn: (message: string) => void } }).logger,
                "warn",
            ).mockImplementation(() => undefined);

            await service.reconcileDocuments();
            await service.reconcileDocuments();

            expect(lockService.runExclusive).not.toHaveBeenCalled();
            expect(backfill.execute).toHaveBeenCalledTimes(2);
            expect(backfill.execute).toHaveBeenCalledWith(
                expect.objectContaining({ shouldContinue: expect.any(Function) }),
                reconciliationPrincipal,
            );
            expect(warn.mock.calls.filter(([message]) =>
                message.includes("EFORMSIGN_RECONCILE_ALLOW_UNLOCKED")))
                .toHaveLength(1);
        });

        it("stops the sweep once the advertised runtime is spent", async () => {
            // SchedulerExecutionGuard only ages a stale token out on the next tick, a day
            // later, so the 30-minute bound is only real if the sweep itself polls it.
            let shouldContinue: (() => boolean) | undefined;
            backfill.execute.mockImplementation((options: { shouldContinue?: () => boolean }) => {
                shouldContinue = options.shouldContinue;
                return Promise.resolve(createSummary());
            });
            const nowSpy = jest.spyOn(Date, "now");
            nowSpy.mockReturnValue(1_000_000);
            const service = createService("true");

            await service.reconcileDocuments();

            expect(shouldContinue?.()).toBe(true);
            nowSpy.mockReturnValue(1_000_000 + 31 * 60 * 1000);
            expect(shouldContinue?.()).toBe(false);
        });

        it("escalates to error only once the sweep has failed several nights running", async () => {
            // This job has no other operator signal — Sentry here is filtered to
            // service-records — so a single bad night stays a warning and a streak does not.
            lockService.runExclusive.mockRejectedValue(new Error("coverage incomplete"));
            const service = createService("true");
            const logger = (service as unknown as {
                logger: { warn: (message: string) => void; error: (message: string) => void };
            }).logger;
            const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
            const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);

            await service.reconcileDocuments();
            await service.reconcileDocuments();
            expect(error).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledTimes(2);

            await service.reconcileDocuments();
            expect(error).toHaveBeenCalledTimes(1);
            expect(error.mock.calls[0]?.[0]).toContain("3 in a row");

            // A good night clears the streak, so the next failure is a warning again.
            lockService.runExclusive.mockImplementationOnce(
                (work: (lease: { isHeld: () => boolean }) => Promise<unknown>) =>
                    work({ isHeld: () => true }),
            );
            await service.reconcileDocuments();
            await service.reconcileDocuments();
            expect(error).toHaveBeenCalledTimes(1);
        });

        it("counts nightly database outages toward the same escalation", async () => {
            // The cooldown lapses hours before the next nightly tick, so it cannot be what
            // surfaces a multi-day outage. If these did not count, a database that never
            // let a sweep finish would stay warning-level forever.
            const connectivityError = Object.assign(new Error("Can't reach database server"), {
                code: "P1001",
            });
            lockService.runExclusive.mockRejectedValue(connectivityError);
            const service = createService("true");
            const logger = (service as unknown as {
                logger: { warn: (message: string) => void; error: (message: string) => void };
            }).logger;
            jest.spyOn(logger, "warn").mockImplementation(() => undefined);
            const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);

            // Ticks are a day apart, so the connectivity cooldown has long lapsed by the
            // next one — without advancing the clock the guard would refuse to start.
            let now = 1_000_000;
            jest.spyOn(Date, "now").mockImplementation(() => now);
            for (let night = 0; night < 3; night += 1) {
                await service.reconcileDocuments();
                now += 24 * 60 * 60 * 1000;
            }

            expect(error).toHaveBeenCalledTimes(1);
            expect(error.mock.calls[0]?.[0]).toContain("3 in a row");
        });

        it("treats a fail-closed sweep as an incomplete run, not a crash", async () => {
            // The sweep fails closed on incomplete coverage. Nightly, that means "this run
            // did not finish reconciling" — tomorrow's run picks up from what landed.
            lockService.runExclusive.mockRejectedValueOnce(
                new Error("Eformsign document coverage incomplete type=01 missing=2"),
            );
            const service = createService("true");

            await expect(service.reconcileDocuments()).resolves.toBeUndefined();

            lockService.runExclusive.mockImplementationOnce(
                (work: (lease: { isHeld: () => boolean }) => Promise<unknown>) =>
                    work({ isHeld: () => true }),
            );
            await service.reconcileDocuments();
            expect(backfill.execute).toHaveBeenCalledTimes(1);
        });

        it("keeps the failure streak when a completed document lacks a current-version audit trail", async () => {
            backfill.execute.mockRejectedValue(
                new Error("Completed eformsign document doc-1 is missing current-version files: audit_trail"),
            );
            const service = createService("true");
            const logger = (service as unknown as {
                logger: { warn: (message: string) => void; error: (message: string) => void };
            }).logger;
            jest.spyOn(logger, "warn").mockImplementation(() => undefined);
            const error = jest.spyOn(logger, "error").mockImplementation(() => undefined);

            await service.reconcileDocuments();
            await service.reconcileDocuments();
            await service.reconcileDocuments();

            expect(backfill.execute).toHaveBeenCalledTimes(3);
            expect(error).toHaveBeenCalledTimes(1);
            expect(error.mock.calls[0]?.[0]).toContain("3 in a row");
            expect(error.mock.calls[0]?.[0]).toContain("audit_trail");
        });

        it("ties shouldContinue to the scheduler lease under the distributed lock", async () => {
            let shouldContinue: (() => boolean) | undefined;
            backfill.execute.mockImplementation((options: { shouldContinue?: () => boolean }) => {
                shouldContinue = options.shouldContinue;
                return Promise.resolve(createSummary());
            });
            const schedulerLease = createSchedulerLeaseMock(true);
            const service = createService("true", false, false, schedulerLease);

            await service.reconcileDocuments();

            expect(shouldContinue?.()).toBe(true);
            schedulerLease.holdsLease.mockReturnValue(false);
            expect(shouldContinue?.()).toBe(false);
        });

        it("ties shouldContinue to the scheduler lease when running unlocked", async () => {
            lockService.isAvailable.mockReturnValue(false);
            let shouldContinue: (() => boolean) | undefined;
            backfill.execute.mockImplementation((options: { shouldContinue?: () => boolean }) => {
                shouldContinue = options.shouldContinue;
                return Promise.resolve(createSummary());
            });
            const schedulerLease = createSchedulerLeaseMock(true);
            const service = createService("true", false, true, schedulerLease);

            await service.reconcileDocuments();

            expect(shouldContinue?.()).toBe(true);
            schedulerLease.holdsLease.mockReturnValue(false);
            expect(shouldContinue?.()).toBe(false);
        });
    });
});

describe("EformsignDocReconcileSchedulerService with completed contracts", () => {
    const fileTypes = ["document", "audit_trail"] as const;
    const detail: EformsignApiDocumentResponse = {
        id: "doc-1",
        document_number: "DOC-1",
        template: { id: "contract-template", name: "계약서" },
        document_name: "산모신생아 건강관리 계약서",
        creator: { recipient_type: "01", id: "staff@example.com", name: "담당자" },
        created_date: Date.parse("2026-07-30T00:00:00.000Z"),
        updated_date: Date.parse("2026-07-30T01:00:00.000Z"),
        current_status: {
            status_type: "050",
            step_type: "06",
            step_index: "3",
            step_name: "완료",
            step_recipients: [],
            step_group: 3,
        },
        fields: [
            { id: EFORMSIGN_END_DATE_FIELD_IDS.year, value: "2026", type: "text" },
            { id: EFORMSIGN_END_DATE_FIELD_IDS.month, value: "08", type: "text" },
            { id: EFORMSIGN_END_DATE_FIELD_IDS.day, value: "14", type: "text" },
        ],
    };

    function createMirrorRepository(branchId: string) {
        const sourceUpdatedDate = new Date(detail.updated_date);
        const syncedAt = new Date("2026-07-30T01:01:00.000Z");
        let state: EformsignDocumentMirrorState = {
            branchId,
            documentId: detail.id,
            detailPayload: detail,
            detailSourceUpdatedDate: sourceUpdatedDate,
            detailSyncedAt: syncedAt,
            syncStatus: "ready",
            syncError: null,
            permanentPurgeRequestedAt: null,
            files: fileTypes.map((fileType) => ({
                fileType,
                contentType: "application/pdf",
                contentDisposition: null,
                byteSize: 5,
                sha256: "stored-pdf-hash",
                sourceUpdatedDate,
                syncedAt,
            })),
        };
        const markSyncFinished: IEformsignDocumentMirrorRepository["markSyncFinished"] =
            async (_documentId, _sourceUpdatedDate, _syncedAt, syncStatus, syncError = null) => {
                state = { ...state, syncStatus, syncError };
                return true;
            };

        return {
            readState: () => state,
            findState: jest.fn(async () => state),
            saveDetail: jest.fn(async (params: SaveEformsignDocumentDetailParams) => {
                state = {
                    ...state,
                    detailPayload: params.detailPayload,
                    detailSourceUpdatedDate: params.sourceUpdatedDate,
                    detailSyncedAt: params.syncedAt,
                    syncStatus: "syncing",
                };
                return true;
            }),
            saveFile: jest.fn(async (file: SaveEformsignDocumentFileParams) => {
                state = { ...state, files: [...state.files.filter(({ fileType }) => fileType !== file.fileType), file] };
                return true;
            }),
            markSyncFinished: jest.fn(markSyncFinished),
            markSyncFailed: jest.fn().mockResolvedValue(undefined),
            findActiveDocumentIds: jest.fn().mockResolvedValue([detail.id]),
            findPermanentPurgeRequestedDocumentIds: jest.fn().mockResolvedValue([]),
        };
    }

    const endDates = [
        { customer: "an end date later than the contract's", endDate: new Date("2026-08-21T00:00:00.000Z") },
        { customer: "an end date earlier than the contract's", endDate: new Date("2026-08-07T00:00:00.000Z") },
        { customer: "no end date", endDate: null },
    ];
    const customers = SERVICE_STATUS_VALUES.flatMap((serviceStatus) =>
        endDates.map((testCase) => ({ ...testCase, serviceStatus })),
    );

    describe.each(customers)("for a customer with status $serviceStatus and $customer", ({ endDate, serviceStatus }) => {
        it.each([
            { scenario: "a current completed contract", newer: false, expectedDownloads: [] },
            { scenario: "a newer version of a completed contract", newer: true, expectedDownloads: fileTypes },
        ])("preserves the customer record when the sweep reconciles $scenario", async ({ newer, expectedDownloads }) => {
            const contractRow = {
                id: 11,
                documentId: detail.id,
                branchId: "branch-1",
                clientId: 7,
                documentKind: "contract",
                serviceRecordCaseId: null,
                revisionId: null,
                templateId: detail.template.id,
                templateName: detail.template.name,
                createdDate: new Date(detail.created_date),
                statusType: detail.current_status.status_type,
                voidedAt: null,
            };
            const remoteDetail = {
                ...detail,
                updated_date: newer ? Date.parse("2026-07-30T02:00:00.000Z") : detail.updated_date,
            };
            const emptyPage = { documents: [], total_rows: 0 };
            const vendor = {
                getInProgressDocumentsPage: jest.fn().mockResolvedValue(emptyPage),
                getCompletedDocumentsPage: jest.fn().mockResolvedValue({
                    documents: [{ ...remoteDetail, fields: undefined }],
                    total_rows: 1,
                }),
                getRejectedDocumentsPage: jest.fn().mockResolvedValue(emptyPage),
                getDocument: jest.fn().mockResolvedValue(remoteDetail),
            };
            const mirrorRepository = createMirrorRepository(contractRow.branchId);
            const recorder = createClientWriteRecorder({
                id: contractRow.clientId,
                branchId: contractRow.branchId,
                eDocId: detail.id,
                endDate,
                serviceStatus,
            }, contractRow, mirrorRepository.readState);
            const downloadDocumentFile = jest.fn<
                ReturnType<EformsignService["downloadDocumentFile"]>,
                Parameters<EformsignService["downloadDocumentFile"]>
            >().mockResolvedValue({
                status: 200,
                body: Buffer.from("%PDF-"),
                contentType: "application/pdf",
                contentDisposition: null,
            });
            const module = await Test.createTestingModule({
                providers: [
                    EformsignDocReconcileSchedulerService,
                    BackfillEformsignDocsUsecase,
                    MirrorUnassignedEformsignDocUsecase,
                    FetchEformsignDocFromApiUsecase,
                    EformsignDocumentMirrorService,
                    ReconcileCompletedMirroredEformsignDocUsecase,
                    LinkMirroredEformsignDocByPhoneUsecase,
                    { provide: ConfigService, useValue: createConfigService("true") },
                    { provide: SystemSettingService, useValue: {} },
                    { provide: HolidayCalendarService, useValue: createHolidayCalendarStub() },
                    { provide: EFORMSIGN_CLIENT_REPOSITORY, useValue: vendor },
                    { provide: EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY, useValue: mirrorRepository },
                    {
                        provide: EFORMSIGN_DOC_REPOSITORY,
                        useValue: {
                            findByDocumentIdUnscoped: jest.fn().mockResolvedValue({
                                branchId: contractRow.branchId,
                                document: { clientId: contractRow.clientId, isVoided: false },
                            }),
                            upsertUnassignedByDocumentId: jest.fn(async (document: unknown) => document),
                        },
                    },
                    {
                        provide: EformsignCredentialBoundary,
                        useValue: {
                            withCredentials: jest.fn(async (
                                _principal: unknown,
                                _operation: unknown,
                                work: (credentials: EformsignProviderCredentials) => Promise<unknown>,
                            ) => work({ accessToken: "test-access", refreshToken: "test-refresh" })),
                        },
                    },
                    { provide: EformsignService, useValue: { downloadDocumentFile } },
                    {
                        provide: EformsignBackfillLockService,
                        useValue: {
                            isAvailable: jest.fn().mockReturnValue(true),
                            runExclusive: jest.fn((work: (lease: { isHeld: () => boolean }) => Promise<unknown>) =>
                                work({ isHeld: () => true })),
                        },
                    },
                    { provide: SchedulerLeaseService, useValue: createSchedulerLeaseMock() },
                    { provide: PrismaService, useValue: recorder.prisma },
                    // The feature module exposes this token if the sweep starts injecting it.
                    { provide: CLIENT_REPOSITORY, useValue: recorder.clientRepository },
                    { provide: ServiceRecordLifecycleService, useValue: recorder.lifecycle },
                ],
            }).compile();
            const execute = jest.spyOn(module.get(BackfillEformsignDocsUsecase), "execute");

            await expectNoLoggerWarningsOrErrors(() =>
                module.get(EformsignDocReconcileSchedulerService).reconcileDocuments(),
            );

            expect(execute).toHaveBeenCalledTimes(1);
            await expect(execute.mock.results[0]?.value).resolves.toMatchObject({ fetched: 1, updated: 1, failed: 0 });
            expect(mirrorRepository.saveDetail).toHaveBeenCalledTimes(newer ? 1 : 0);
            expect(downloadDocumentFile.mock.calls.map(([, , fileType]) => fileType)).toEqual(expectedDownloads);
            // Missing table delegates send the linker down a branch production never takes.
            expect(recorder.prisma.employee_schedule.findMany).toHaveBeenCalled();
            expect(recorder.writes).toEqual([{
                via: "client.updateMany",
                args: {
                    where: { id: 7, branchId: "branch-1", eDocId: "doc-1" },
                    data: { eDocId: "doc-1" },
                },
            }]);
            expect(recorder.clientRow).toEqual({ ...recorder.clientBefore, eDocId: "doc-1" });
        });
    });
});
