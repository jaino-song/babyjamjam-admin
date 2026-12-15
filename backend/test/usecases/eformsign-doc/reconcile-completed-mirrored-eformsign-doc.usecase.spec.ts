// These business regressions model the explicit legacy/no-authority dependency.
// Real authority SQL and paired writer denials run in eformsign-contract-authority-writers.spec.ts.
jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    discoverAuthorityClientIds: jest.fn().mockResolvedValue([]),
    assertAuthorityPointerWrite: jest.fn().mockResolvedValue(undefined),
    assertNoUnresolvedAuthorityForDocuments: jest.fn().mockResolvedValue(undefined),
}));

import { ReconcileCompletedMirroredEformsignDocUsecase } from "application/usecases/eformsign-doc/reconcile-completed-mirrored-eformsign-doc.usecase";
import { EFORMSIGN_END_DATE_FIELD_IDS } from "application/usecases/eformsign-doc/eformsign-end-date-field-ids";
import { LinkMirroredEformsignDocByPhoneUsecase } from "application/usecases/eformsign-doc/link-mirrored-eformsign-doc-by-phone.usecase";
import { EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";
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

    function createPeriodRegressionReconciler(
        clientRepository: { findById: jest.Mock; update: jest.Mock },
        periodWrite: jest.Mock,
    ) {
        linkMirroredDocumentByPhoneUsecase.execute.mockImplementationOnce(async () =>
            (await clientRepository.findById("branch-1", 71)) ? "linked" : "no_match",
        );
        const lifecycle = new Proxy(serviceRecordLifecycle, {
            get: (target, key) => key === "completeServiceRecordSnapshotIfReady"
                ? target.completeServiceRecordSnapshotIfReady
                : periodWrite,
        });
        return new ReconcileCompletedMirroredEformsignDocUsecase(
            linkMirroredDocumentByPhoneUsecase as never,
            mirrorRepository as never,
            lifecycle as never,
        );
    }

    it("preserves the linked client period on reconciliation of a completed contract", async () => {
        const clientEndDate = new Date("2026-08-21T00:00:00.000Z");
        const client = { id: 71, endDate: clientEndDate };
        const clientRepository = { findById: jest.fn().mockResolvedValue(client), update: jest.fn() };
        const periodWrite = jest.fn().mockResolvedValue(true);
        const contract = {
            ...detail,
            fields: [
                { id: EFORMSIGN_END_DATE_FIELD_IDS.year, value: "2026", type: "text" },
                { id: EFORMSIGN_END_DATE_FIELD_IDS.month, value: "08", type: "text" },
                { id: EFORMSIGN_END_DATE_FIELD_IDS.day, value: "14", type: "text" },
            ],
        };
        mirrorRepository.findState.mockResolvedValue(readyState({ detailPayload: contract }));
        const reconciler = createPeriodRegressionReconciler(clientRepository, periodWrite);

        await expect(reconciler.execute({ documentId: "doc-1", detail: contract })).resolves.toBe("linked");
        expect(linkMirroredDocumentByPhoneUsecase.execute).toHaveBeenCalledWith("doc-1", undefined, {
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        });
        expect(periodWrite).not.toHaveBeenCalled();
        expect(clientRepository.update).not.toHaveBeenCalled();
        expect(client.endDate).toEqual(clientEndDate);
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
    const endDateFields = [
        { id: "계약 종료 년도", value: "2026", type: "text" },
        { id: "계약 종료 월", value: "08", type: "text" },
        { id: "계약 종료 일", value: "14", type: "text" },
    ];
    const completedDetail = (fields: Array<{ id: string; value: string; type: string }>) => ({
        ...detail,
        fields,
    }) as EformsignApiDocumentResponse;

    /** A ready, completed contract assigned to client 7 whose pointer is still null. */
    function build(options: { voided: boolean; fields: Array<{ id: string; value: string; type: string }> }) {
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
        const transaction = {
            $executeRaw: jest.fn().mockResolvedValue(1),
            $queryRaw: jest.fn().mockResolvedValue([{ id: 11 }]),
            eformsign_doc: {
                findUnique: jest.fn().mockResolvedValue(row),
                // D3 blocker query: no newer voided contract.
                findFirst: jest.fn().mockResolvedValue(null),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({ id: 7, branchId: "branch-1", eDocId: null }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            // Empty delegates: the document/client-only seam (no service-record lock surface).
            employee_schedule: {},
            service_record_case: {},
        };
        const prisma = {
            eformsign_doc: { findUnique: jest.fn().mockResolvedValue(row) },
            $transaction: jest.fn((work: (tx: typeof transaction) => Promise<unknown>) => work(transaction)),
        };
        const lifecycle = {
            ensureAllForClient: jest.fn().mockResolvedValue([]),
            resolveCalendarBeforeTransaction: jest.fn().mockResolvedValue(undefined),
            completeServiceRecordSnapshotIfReady: jest.fn().mockResolvedValue(false),
        };
        const holidayCalendar = createHolidayCalendarStub();
        const linker = new LinkMirroredEformsignDocByPhoneUsecase(
            prisma as never,
            { get: jest.fn() } as never,
            {} as never,
            holidayCalendar,
            undefined,
            lifecycle as never,
            undefined,
        );
        const mirrorRepository = { findState: jest.fn().mockResolvedValue(readyState({
            detailPayload: completedDetail(options.fields),
        })) };
        const reconciler = new ReconcileCompletedMirroredEformsignDocUsecase(
            linker,
            mirrorRepository as never,
            lifecycle as never,
        );
        return { reconciler, transaction, lifecycle };
    }

    const run = (reconciler: ReconcileCompletedMirroredEformsignDocUsecase) => reconciler.execute({
        documentId: "doc-1",
        detail,
    });

    it("writes no client pointer, assignment or lifecycle for a voided ready completion", async () => {
        const { reconciler, transaction, lifecycle } = build({ voided: true, fields: endDateFields });

        await expect(run(reconciler)).resolves.toBe("skipped");

        expect(transaction.client.updateMany).not.toHaveBeenCalled();
        expect(transaction.eformsign_doc.updateMany).not.toHaveBeenCalled();
        expect(lifecycle.ensureAllForClient).not.toHaveBeenCalled();
    });

    it("does not throw for a voided completion whose mirror carries no fields", async () => {
        const { reconciler, transaction } = build({ voided: true, fields: [] });

        await expect(run(reconciler)).resolves.toBe("skipped");

        expect(transaction.client.updateMany).not.toHaveBeenCalled();
    });

    it("still repairs the pointer of a live completion (control)", async () => {
        const { reconciler, transaction, lifecycle } = build({ voided: false, fields: endDateFields });

        await expect(run(reconciler)).resolves.toBe("linked");

        expect(transaction.client.updateMany).toHaveBeenCalledWith({
            where: { id: 7, branchId: "branch-1", eDocId: null },
            data: { eDocId: "doc-1" },
        });
        expect(lifecycle.ensureAllForClient).toHaveBeenCalledTimes(1);
    });
});
