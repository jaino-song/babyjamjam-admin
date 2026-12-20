// These business regressions model the explicit legacy/no-authority dependency.
// Real authority SQL and paired writer denials run in eformsign-contract-authority-writers.spec.ts.
jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";

import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { SystemSettingService } from "application/services/system-setting.service";
import { EFORMSIGN_END_DATE_FIELD_IDS } from "application/usecases/eformsign-doc/eformsign-end-date-field-ids";
import { LinkMirroredEformsignDocByPhoneUsecase } from "application/usecases/eformsign-doc/link-mirrored-eformsign-doc-by-phone.usecase";
import { ReconcileCompletedMirroredEformsignDocUsecase } from "application/usecases/eformsign-doc/reconcile-completed-mirrored-eformsign-doc.usecase";
import { CLIENT_REPOSITORY } from "domain/repositories/client.repository.interface";
import { EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY } from "domain/repositories/eformsign-document-mirror.repository.interface";
import { EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";
import { SERVICE_STATUS, SERVICE_STATUS_VALUES, type ServiceStatusType } from "domain/value-objects/service-status.vo";
import { PrismaService } from "infrastructure/database/prisma.service";

import { createClientWriteRecorder, expectNoLoggerWarningsOrErrors } from "../../utils/client-write-recorder";
import { createHolidayCalendarStub } from "../../utils/holiday-calendar.stub";

const detail = {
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
    fields: [],
} as EformsignApiDocumentResponse;

function readyState(overrides: Record<string, unknown> = {}) {
    const detailSourceUpdatedDate = new Date("2026-07-30T01:00:00.000Z");
    const detailSyncedAt = new Date("2026-07-30T01:01:00.000Z");
    return {
        branchId: "branch-1",
        detailPayload: detail,
        detailSourceUpdatedDate,
        detailSyncedAt,
        syncStatus: "ready",
        permanentPurgeRequestedAt: null,
        files: ["document", "audit_trail"].map((fileType) => ({
            fileType,
            sourceUpdatedDate: detailSourceUpdatedDate,
        })),
        ...overrides,
    };
}

describe("ReconcileCompletedMirroredEformsignDocUsecase", () => {
    const linkMirroredDocumentByPhoneUsecase = {
        execute: jest.fn(),
    };
    const mirrorRepository = {
        findState: jest.fn(),
    };
    const serviceRecordLifecycle = {
        completeServiceRecordSnapshotIfReady: jest.fn(),
    };

    let usecase: ReconcileCompletedMirroredEformsignDocUsecase;

    beforeEach(() => {
        usecase = new ReconcileCompletedMirroredEformsignDocUsecase(
            linkMirroredDocumentByPhoneUsecase as never,
            mirrorRepository as never,
            serviceRecordLifecycle as never,
        );
        linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("linked");
        mirrorRepository.findState.mockResolvedValue(readyState());
        serviceRecordLifecycle.completeServiceRecordSnapshotIfReady.mockResolvedValue(true);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it("passes the current ready mirror generation to the linker", async () => {
        const staleDetail = { ...detail, fields: [{ id: "계약 종료 일", value: "01", type: "text" }] };
        await usecase.execute({ documentId: "doc-1", detail: staleDetail });

        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith(
            "doc-1",
            undefined,
            {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        );
    });

    it("forwards automation suppression to the linker", async () => {
        await usecase.execute({
            documentId: "doc-1",
            detail,
            options: { suppressOutboundAutomation: true },
        });

        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith(
            "doc-1",
            { suppressOutboundAutomation: true },
            {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        );
    });

    it("passes the generation observed before linking to the linker", async () => {
        await usecase.execute({ documentId: "doc-1", detail });

        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith(
            "doc-1",
            undefined,
            {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        );
    });

    it("passes needs_confirmation through without linking or completing a snapshot", async () => {
        linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("needs_confirmation");
        await expect(usecase.execute({
            documentId: "doc-1", detail,
        })).resolves.toBe("needs_confirmation");

        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledTimes(1);
        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

    it("stops all completion effects when the atomic link fence loses", async () => {
        linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("mirror_not_ready");

        await expect(usecase.execute({ documentId: "doc-1", detail }))
            .resolves.toBe("mirror_not_ready");

        expect(mirrorRepository.findState).toHaveBeenCalledTimes(1);
        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

    it("does not link or trigger durable completion effects when the current mirror is not ready", async () => {
        mirrorRepository.findState.mockResolvedValue(readyState({
            syncStatus: "partial",
        }));

        await expect(usecase.execute({ documentId: "doc-1", detail })).resolves.toBe(
            "mirror_not_ready",
        );

        expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

    it("does not link or trigger completion effects after permanent purge is requested", async () => {
        mirrorRepository.findState.mockResolvedValue(readyState({
            permanentPurgeRequestedAt: new Date("2026-07-30T01:02:00.000Z"),
        }));

        await expect(usecase.execute({ documentId: "doc-1", detail }))
            .resolves.toBe("mirror_not_ready");

        expect(linkMirroredDocumentByPhoneUsecase.execute).not.toHaveBeenCalled();
        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

    it("recovers a 062 service-record completion", async () => {
        linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("skipped");
        mirrorRepository.findState.mockResolvedValue(readyState({
            detailPayload: {
                ...detail,
                current_status: { ...detail.current_status, status_type: "062" },
            },
        }));

        await usecase.execute({ documentId: "doc-1", detail });

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady)
            .toHaveBeenCalledWith({
                branchId: "branch-1",
                documentId: "doc-1",
                mirrorVersion: {
                    detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
                },
            });
    });

    it("defers a service-record lifecycle transition when the completion claim has not run", async () => {
        linkMirroredDocumentByPhoneUsecase.execute.mockResolvedValue("skipped");

        await expect(usecase.execute({
            documentId: "doc-1",
            detail,
            deferServiceRecordLifecycle: true,
        })).resolves.toBe("skipped");

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady)
            .not.toHaveBeenCalled();
    });

    it("reconciles a service-record lifecycle against the ready mirror generation after status projection", async () => {
        await expect(usecase.reconcileServiceRecordSnapshotCompletion("doc-1"))
            .resolves.toBe(true);

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady)
            .toHaveBeenCalledWith({
                branchId: "branch-1",
                documentId: "doc-1",
                mirrorVersion: {
                    detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
                },
        });
    });

    it("reports no change when a ready service-record lifecycle is already complete", async () => {
        serviceRecordLifecycle.completeServiceRecordSnapshotIfReady.mockResolvedValue(false);

        await expect(usecase.reconcileServiceRecordSnapshotCompletion("doc-1"))
            .resolves.toBe(false);

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady)
            .toHaveBeenCalledWith({
                branchId: "branch-1",
                documentId: "doc-1",
                mirrorVersion: {
                    detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                    detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
                },
            });
    });

    it("leaves service-record lifecycle completion retryable when its mirror is no longer ready", async () => {
        mirrorRepository.findState.mockResolvedValue(readyState({ syncStatus: "partial" }));

        await expect(usecase.reconcileServiceRecordSnapshotCompletion("doc-1"))
            .resolves.toBeNull();

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

    it("does not run the snapshot lifecycle for a linked contract at 062", async () => {
        mirrorRepository.findState.mockResolvedValue(readyState({
            detailPayload: {
                ...detail,
                current_status: { ...detail.current_status, status_type: "062" },
            },
        }));

        await usecase.execute({ documentId: "doc-1", detail });

        expect(serviceRecordLifecycle.completeServiceRecordSnapshotIfReady).not.toHaveBeenCalled();
    });

});

describe("ReconcileCompletedMirroredEformsignDocUsecase with the real linker", () => {
    const voidedAt = new Date("2026-10-01T00:00:00.000Z");
    const laterEndDate = new Date("2026-08-21T00:00:00.000Z");
    const endDateFields = [
        { id: EFORMSIGN_END_DATE_FIELD_IDS.year, value: "2026", type: "text" },
        { id: EFORMSIGN_END_DATE_FIELD_IDS.month, value: "08", type: "text" },
        { id: EFORMSIGN_END_DATE_FIELD_IDS.day, value: "14", type: "text" },
    ];

    async function build(options: {
        voided: boolean;
        fields: typeof endDateFields;
        eDocId: string | null;
        endDate: Date | null;
        serviceStatus?: ServiceStatusType;
    }) {
        const contract = { ...detail, fields: options.fields };
        const mirrorState = readyState({ detailPayload: contract });
        const row = {
            id: 11,
            documentId: "doc-1",
            documentKind: null,
            serviceRecordCaseId: null,
            revisionId: null,
            templateId: "contract-template",
            templateName: null,
            stepRecipientSms: null,
            customerPhone: null,
            detailPayload: null,
            statusType: "050",
            branchId: "branch-1",
            clientId: 7,
            createdDate: new Date("2026-07-30T00:00:00.000Z"),
            voidedAt: options.voided ? voidedAt : null,
        };
        const recorder = createClientWriteRecorder({
            id: row.clientId,
            branchId: row.branchId,
            eDocId: options.eDocId,
            endDate: options.endDate,
            serviceStatus: options.serviceStatus ?? SERVICE_STATUS.WAITING,
        }, row, () => mirrorState);
        const module = await Test.createTestingModule({
            providers: [
                ReconcileCompletedMirroredEformsignDocUsecase,
                LinkMirroredEformsignDocByPhoneUsecase,
                { provide: PrismaService, useValue: recorder.prisma },
                // The feature module exposes this token if reconciliation starts injecting it.
                { provide: CLIENT_REPOSITORY, useValue: recorder.clientRepository },
                { provide: ServiceRecordLifecycleService, useValue: recorder.lifecycle },
                { provide: ConfigService, useValue: { get: jest.fn() } },
                { provide: SystemSettingService, useValue: {} },
                { provide: HolidayCalendarService, useValue: createHolidayCalendarStub() },
                {
                    provide: EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY,
                    useValue: { findState: jest.fn().mockResolvedValue(mirrorState) },
                },
            ],
        }).compile();
        return {
            ...recorder,
            run: () => module.get(ReconcileCompletedMirroredEformsignDocUsecase).execute({
                documentId: "doc-1",
                detail: contract,
            }),
        };
    }

    it("writes no client pointer, assignment or lifecycle for a voided ready completion", async () => {
        const { run, writes, prisma, lifecycle } = await build({
            voided: true,
            fields: endDateFields,
            eDocId: null,
            endDate: laterEndDate,
        });

        await expect(run()).resolves.toBe("skipped");

        expect(writes).toEqual([]);
        expect(prisma.eformsign_doc.updateMany).not.toHaveBeenCalled();
        expect(lifecycle.ensureAllForClient).not.toHaveBeenCalled();
    });

    it("does not throw for a voided completion whose mirror carries no fields", async () => {
        const { run, writes } = await build({ voided: true, fields: [], eDocId: null, endDate: laterEndDate });

        await expect(run()).resolves.toBe("skipped");

        expect(writes).toEqual([]);
    });

    const endDates = [
        { customer: "an end date later than the contract's", endDate: laterEndDate },
        { customer: "an end date earlier than the contract's", endDate: new Date("2026-08-07T00:00:00.000Z") },
        { customer: "no end date", endDate: null },
    ];
    const customers = SERVICE_STATUS_VALUES.flatMap((serviceStatus) =>
        endDates.map((testCase) => ({ ...testCase, serviceStatus })),
    );

    describe.each(customers)("for a customer with status $serviceStatus and $customer", ({ endDate, serviceStatus }) => {
        it.each([
            { scenario: "setting a missing pointer", eDocId: null, result: "linked" },
            { scenario: "refreshing an existing pointer", eDocId: "doc-1", result: "already_linked" },
        ])("preserves the customer record when $scenario after contract completion", async ({ eDocId, result }) => {
            const { run, writes, clientBefore, clientRow, lifecycle, prisma } = await build({
                voided: false,
                fields: endDateFields,
                eDocId,
                endDate,
                serviceStatus,
            });

            const actualResult = await expectNoLoggerWarningsOrErrors(run);

            expect(actualResult).toBe(result);
            // Missing table delegates send the linker down a branch production never takes.
            expect(prisma.employee_schedule.findMany).toHaveBeenCalled();
            expect(writes).toEqual([{
                via: "client.updateMany",
                args: {
                    where: { id: 7, branchId: "branch-1", eDocId },
                    data: { eDocId: "doc-1" },
                },
            }]);
            expect(clientRow).toEqual({ ...clientBefore, eDocId: "doc-1" });
            expect(lifecycle.ensureAllForClient).toHaveBeenCalledTimes(1);
        });
    });
});
