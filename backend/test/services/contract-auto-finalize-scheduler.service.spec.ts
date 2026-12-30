import { Logger } from "@nestjs/common";
import {
    ContractAutoFinalizeSchedulerService,
    CONTRACT_AUTO_FINALIZE_CRON,
    CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE,
    CONTRACT_AUTO_FINALIZE_TIME_ZONE,
} from "application/services/contract-auto-finalize-scheduler.service";
import type { ReviewStageContract } from "domain/repositories/eformsign-doc.repository.interface";
import { isoDateInKorea } from "domain/utils/business-days";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureBackendError: jest.fn(),
}));

const capture = jest.mocked(captureBackendError);

function contract(overrides: Partial<ReviewStageContract> = {}): ReviewStageContract {
    return {
        documentId: "doc-1",
        branchId: "branch-1",
        customerName: "송가연",
        // Yesterday in KST: due at every midnight run regardless of when the test runs.
        contractEndDate: isoDateInKorea(new Date(Date.now() - 24 * 60 * 60 * 1000)),
        expired: false,
        autoFinalizeAttempts: 0,
        autoFinalizeLastAttemptAt: null,
        autoFinalizeLastError: null,
        clientEndDate: null,
        clientRecordCompletion: "none",
        isCurrentContract: false,
        ...overrides,
    };
}

function documentRow(overrides: Partial<{
    statusType: string;
    voidedAt: Date | null;
    customerName: string | null;
    stepRecipientName: string;
    expired: boolean;
}> = {}) {
    return {
        document: {
            statusType: "070",
            voidedAt: null,
            customerName: "송가연",
            stepRecipientName: "수신자",
            ...overrides,
        },
        branchId: "branch-1",
    };
}

describe("ContractAutoFinalizeSchedulerService", () => {
    const sinceDate = "2020-01-01";
    let configValues: Record<string, string | undefined>;
    let repository: {
        findReviewStageContracts: jest.Mock;
        findByDocumentIdUnscoped: jest.Mock;
        findCompletionHealMetadata: jest.Mock;
        recordAutoFinalizeFailure: jest.Mock;
    };
    let documentJobService: { enqueueFinalizeDocument: jest.Mock };
    let notificationService: { sendToBranchUsers: jest.Mock };
    let systemSettingService: { getContractAutoFinalizeConfig: jest.Mock };
    let service: ContractAutoFinalizeSchedulerService;

    afterEach(() => {
        jest.restoreAllMocks();
    });

    beforeEach(() => {
        capture.mockClear();
        configValues = {
            CONTRACT_AUTO_FINALIZE_ENABLED: "true",
            CONTRACT_AUTO_FINALIZE_SINCE: sinceDate,
            EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED: "true",
        };
        repository = {
            findReviewStageContracts: jest.fn().mockResolvedValue([]),
            findByDocumentIdUnscoped: jest.fn().mockResolvedValue(documentRow()),
            findCompletionHealMetadata: jest.fn().mockResolvedValue({ permanentPurgeRequestedAt: null }),
            recordAutoFinalizeFailure: jest.fn().mockResolvedValue(1),
        };
        documentJobService = {
            enqueueFinalizeDocument: jest.fn().mockResolvedValue({
                job: { id: "job-1", status: "queued" },
                existing: false,
            }),
        };
        notificationService = { sendToBranchUsers: jest.fn().mockResolvedValue({ sent: 1, failed: 0 }) };
        systemSettingService = {
            getContractAutoFinalizeConfig: jest.fn().mockResolvedValue({ enabled: true, graceDays: 0, maxAttempts: 3 }),
        };
        service = new ContractAutoFinalizeSchedulerService(
            { get: (key: string) => configValues[key] } as never,
            repository as never,
            documentJobService as never,
            notificationService as never,
            createSchedulerLeaseMock(),
            systemSettingService as never,
        );
    });

    it("runs every day at 17:00 KST", () => {
        expect(CONTRACT_AUTO_FINALIZE_CRON).toBe("0 17 * * *");
        expect(CONTRACT_AUTO_FINALIZE_TIME_ZONE).toBe("Asia/Seoul");
    });

    it("does nothing while the kill-switch is off", async () => {
        configValues["CONTRACT_AUTO_FINALIZE_ENABLED"] = undefined;
        await service.autoFinalizeDueContracts();
        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
    });

    it("does not produce jobs while the accepting flag is off", async () => {
        configValues["EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED"] = "false";
        repository.findReviewStageContracts.mockResolvedValue([contract()]);

        await service.autoFinalizeDueContracts();

        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
        expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
    });

    it("refuses to run without a valid activation date (the backlog fence)", async () => {
        configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = undefined;
        await service.autoFinalizeDueContracts();
        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();

        configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = "08/08/2026";
        await service.autoFinalizeDueContracts();
        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
    });

    describe("production activation date", () => {
        const eligible = () => contract({ contractEndDate: "2026-12-29" });
        const tooOld = () => contract({ contractEndDate: "2026-12-28" });

        beforeEach(() => {
            configValues["NODE_ENV"] = "production";
            jest.useFakeTimers({ now: new Date("2027-01-10T08:00:00.000Z") });
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it.each([["unset", undefined], ["blank", " "]])(
            "takes contracts ending from 2026-12-29 when the setting is %s",
            async (_label, value) => {
                configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = value;

                repository.findReviewStageContracts.mockResolvedValue([tooOld()]);
                await service.autoFinalizeDueContracts();
                expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
                await expect(service.findDueEndDate("doc-1")).resolves.toBeNull();

                repository.findReviewStageContracts.mockResolvedValue([eligible()]);
                await service.autoFinalizeDueContracts();
                expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
                await expect(service.findDueEndDate("doc-1")).resolves.toBe("2026-12-29");
            },
        );

        it("keeps a configured date over the default", async () => {
            configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = "2026-12-30";
            repository.findReviewStageContracts.mockResolvedValue([eligible()]);

            await service.autoFinalizeDueContracts();

            expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
        });

        it("still refuses a malformed date", async () => {
            configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = "29/12/2026";

            await service.autoFinalizeDueContracts();

            expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
        });
    });

    it("enqueues a due contract with its stored end date prefilled", async () => {
        const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        const due = contract({ contractEndDate: isoDateInKorea() });
        repository.findReviewStageContracts.mockResolvedValue([due]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledWith({
            branchId: "branch-1",
            requestKey: `auto_finalize:doc-1:${isoDateInKorea()}`,
            documentId: "doc-1",
            prefillEndDate: due.contractEndDate,
            source: "auto_finalize",
            createdByUserId: null,
        });
        expect(logSpy).toHaveBeenCalledWith(
            `[Contract Auto Finalize] Enqueued doc-1 (end date ${due.contractEndDate}, request auto_finalize:doc-1:${isoDateInKorea()})`,
        );
        expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining("Reused"));
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("prefills the client's final end date on the client's current contract only", async () => {
        const moved = isoDateInKorea(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000));
        const current = contract({ documentId: "doc-current", clientEndDate: moved, isCurrentContract: true });
        const older = contract({ documentId: "doc-older", clientEndDate: moved, isCurrentContract: false });
        repository.findReviewStageContracts.mockResolvedValue([current, older]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument.mock.calls.map(([input]) => [input.documentId, input.prefillEndDate]))
            .toEqual([["doc-current", moved], ["doc-older", older.contractEndDate]]);
    });

    it("holds a contract whose client record is open: no job, no attempt, no notification, retried next night", async () => {
        const held = contract({
            documentId: "doc-open",
            clientEndDate: "2026-12-10",
            clientRecordCompletion: "incomplete",
        });
        repository.findReviewStageContracts.mockResolvedValue([held]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        expect(capture).not.toHaveBeenCalled();

        // The next night the record is complete: the same contract is taken as before.
        repository.findReviewStageContracts.mockResolvedValue([
            { ...held, clientRecordCompletion: "complete" as const },
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledWith(
            expect.objectContaining({ documentId: "doc-open", source: "auto_finalize" }),
        );
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("keeps taking the other due contracts when one is held for its record", async () => {
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "doc-open", clientEndDate: "2026-12-10", clientRecordCompletion: "incomplete" }),
            contract({ documentId: "doc-free", clientEndDate: "2026-12-10", clientRecordCompletion: "complete" }),
            contract({ documentId: "doc-old", clientEndDate: "2026-11-30", clientRecordCompletion: "incomplete" }),
            contract({ documentId: "doc-none" }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument.mock.calls.map(([input]) => input.documentId))
            .toEqual(["doc-free", "doc-old", "doc-none"]);
    });

    it("enqueues exactly once per eligible document without calling the browser finalizer", async () => {
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "doc-1" }),
            contract({ documentId: "doc-2" }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(2);
        expect(documentJobService.enqueueFinalizeDocument.mock.calls.map(([input]) => input.documentId))
            .toEqual(["doc-1", "doc-2"]);
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
    });

    it("skips ineligible contracts: future end date, missing end date, exhausted retries", async () => {
        const tomorrowKst = isoDateInKorea(new Date(Date.now() + 24 * 60 * 60 * 1000));
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "future", contractEndDate: tomorrowKst }),
            contract({ documentId: "no-date", contractEndDate: null }),
            contract({ documentId: "exhausted", autoFinalizeAttempts: 3 }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
    });

    it("enqueues only the live contract in a due batch that also contains an expired contract", async () => {
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "expired-doc", expired: true }),
            contract({ documentId: "live-doc" }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledWith(
            expect.objectContaining({ documentId: "live-doc" }),
        );
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("logs one expiry summary for a batch of two expired contracts", async () => {
        const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "expired-doc-1", expired: true }),
            contract({ documentId: "expired-doc-2", expired: true }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith(
            expect.stringContaining("2 contract(s) skipped: step deadline expired on eformsign"),
        );
    });

    it("does not log an expiry summary when no contract was skipped for expiry", async () => {
        const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        repository.findReviewStageContracts.mockResolvedValue([contract({ documentId: "live-doc" })]);

        await service.autoFinalizeDueContracts();

        expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining("skipped: step deadline expired"));
    });

    it("keeps processing the rest of the batch when queue production fails", async () => {
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "fails" }),
            contract({ documentId: "succeeds" }),
        ]);
        documentJobService.enqueueFinalizeDocument
            .mockRejectedValueOnce(new Error("queue unavailable"))
            .mockResolvedValueOnce({ job: { id: "job-2", status: "queued" }, existing: false });

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(2);
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it.each(["processing", "failed"])("reports an existing %s job without enqueuing again or consuming attempts", async (status) => {
        const logSpy = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        const due = contract({ documentId: "existing-document" });
        repository.findReviewStageContracts.mockResolvedValue([due]);
        documentJobService.enqueueFinalizeDocument.mockResolvedValue({
            job: { id: "existing-job", status },
            existing: true,
        });

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledWith({
            branchId: "branch-1",
            requestKey: `auto_finalize:existing-document:${isoDateInKorea()}`,
            documentId: "existing-document",
            prefillEndDate: due.contractEndDate,
            source: "auto_finalize",
            createdByUserId: null,
        });
        expect(logSpy).toHaveBeenCalledWith(
            `[Contract Auto Finalize] Reused existing job existing-job for existing-document (status ${status})`,
        );
        expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining("Enqueued existing-document"));
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("keeps the existing branch exhaustion notification callable for terminal worker handling", async () => {
        const notifyExhausted = (service as unknown as {
            notifyExhausted: (contract: ReviewStageContract, reason: string) => Promise<void>;
        }).notifyExhausted;
        await notifyExhausted.call(service, contract({ documentId: "doc-1" }), "vendor 500");

        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        const [branchId, , , data, options] = notificationService.sendToBranchUsers.mock.calls[0];
        expect(branchId).toBe("branch-1");
        expect(data).toMatchObject({
            type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE,
            documentId: "doc-1",
            url: "/contracts?documentId=doc-1",
        });
        expect(options).toEqual({
            dedupe: { type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE, documentId: "doc-1" },
        });
    });

    it("notifies on exhaustion when the document has left the pool", async () => {
        repository.findReviewStageContracts.mockResolvedValue([]);
        repository.findByDocumentIdUnscoped.mockResolvedValue(documentRow({ statusType: "060" }));

        await service.recordTerminalFailure("doc-1", "PRE_SEND_RETRY_EXHAUSTED", 3);

        expect(repository.findByDocumentIdUnscoped).toHaveBeenCalledWith("doc-1");
        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        expect(notificationService.sendToBranchUsers.mock.calls[0][2]).toContain("3회");
    });

    it("states the cause in the exhaustion notice when the end date is before the contract start", async () => {
        await service.recordTerminalFailure("doc-1", "END_DATE_BEFORE_CONTRACT_START", 3);

        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        expect(notificationService.sendToBranchUsers.mock.calls[0][2]).toBe(
            "송가연님의 계약서 자동 검토 완료가 3회 모두 실패했어요. 종료일이 계약서에 적힌 시작일보다 빨라서 완료 처리하지 않았어요. 종료일을 확인해 주세요. (END_DATE_BEFORE_CONTRACT_START)",
        );
    });

    it("does not notify below the branch's attempt limit", async () => {
        await service.recordTerminalFailure("doc-1", "PRE_SEND_RETRY_EXHAUSTED", 2);

        expect(systemSettingService.getContractAutoFinalizeConfig).toHaveBeenCalledWith("branch-1");
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("skips the lookup when no terminal attempt was recorded", async () => {
        await service.recordTerminalFailure("doc-1", "PRE_SEND_RETRY_EXHAUSTED", null);

        expect(repository.findByDocumentIdUnscoped).not.toHaveBeenCalled();
        expect(repository.findCompletionHealMetadata).not.toHaveBeenCalled();
        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("notifies immediately when a job is parked without reading the attempt limit", async () => {
        const documentId = "doc /1";

        await service.recordParked(documentId, "PROVIDER_STATE_UNFINISHED");

        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
            "branch-1",
            "계약서 자동 완료 실패",
            "송가연님의 계약서 자동 검토 완료를 끝내지 못했어요. 자동으로 다시 시도하지 않으니 수동 확인이 필요합니다. (PROVIDER_STATE_UNFINISHED)",
            {
                type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE,
                documentId,
                url: "/contracts?documentId=doc%20%2F1",
            },
            { dedupe: { type: CONTRACT_AUTO_FINALIZE_FAILED_NOTIFICATION_TYPE, documentId } },
        );
        expect(systemSettingService.getContractAutoFinalizeConfig).not.toHaveBeenCalled();
    });

    it.each([
        ["  김테스트 ", "박테스트", "김테스트님"],
        ["", " 박테스트 ", "박테스트님"],
        ["", " 수신자 ", "고객 미확인님"],
    ])("uses the customer label for customer %j and recipient %j", async (customerName, stepRecipientName, label) => {
        repository.findByDocumentIdUnscoped.mockResolvedValue(documentRow({ customerName, stepRecipientName }));

        await service.recordParked("doc-1", "PROVIDER_STATE_UNFINISHED");

        expect(notificationService.sendToBranchUsers.mock.calls[0][2]).toContain(label);
    });

    it.each([
        { statusType: "062" },
        { statusType: "070", expired: true },
    ])("notifies for a still-open document with %j", async (document) => {
        repository.findByDocumentIdUnscoped.mockResolvedValue(documentRow(document));

        await service.recordParked("doc-1", "PROVIDER_STATE_UNFINISHED");

        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
    });

    describe.each(["recordParked", "recordTerminalFailure"] as const)("%s", (method) => {
        function recordOutcome() {
            return method === "recordParked"
                ? service.recordParked("doc-1", "PROVIDER_STATE_UNFINISHED")
                : service.recordTerminalFailure("doc-1", "PROVIDER_STATE_UNFINISHED", 3);
        }

        it.each([
            { label: "missing", row: null, warning: "doc-1.*row was not found" },
            { label: "voided", row: documentRow({ voidedAt: new Date() }) },
            { label: "without a branch", row: { ...documentRow(), branchId: null }, warning: "doc-1.*has no branch; cannot notify" },
        ])("does not notify for a document that is $label", async ({ row, warning }) => {
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            repository.findByDocumentIdUnscoped.mockResolvedValue(row);

            await expect(recordOutcome()).resolves.toBeUndefined();

            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            if (warning) {
                expect(warn).toHaveBeenCalledWith(expect.stringMatching(warning));
            } else {
                expect(warn).not.toHaveBeenCalled();
            }
        });

        it.each(["050", "072", "061", "080", "090", "099", " doc_accept_reviewer "])(
            "silently skips a document with terminal status %j",
            async (statusType) => {
                const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
                repository.findByDocumentIdUnscoped.mockResolvedValue(documentRow({ statusType }));

                await expect(recordOutcome()).resolves.toBeUndefined();

                expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
                expect(warn).not.toHaveBeenCalled();
            },
        );

        it("silently skips a document with a pending permanent purge", async () => {
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            repository.findCompletionHealMetadata.mockResolvedValue({ permanentPurgeRequestedAt: new Date() });

            await expect(recordOutcome()).resolves.toBeUndefined();

            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it.each(["findByDocumentIdUnscoped", "findCompletionHealMetadata"] as const)(
            "captures a %s failure without throwing or notifying",
            async (read) => {
                const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
                const error = new Error("document lookup unavailable");
                repository[read].mockRejectedValue(error);

                await expect(recordOutcome()).resolves.toBeUndefined();

                expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
                expect(capture).toHaveBeenCalledTimes(1);
                expect(capture).toHaveBeenCalledWith(error, {
                    handled: true,
                    operation: "contract-auto-finalize-scheduler:notify",
                });
                expect(log).toHaveBeenCalledTimes(1);
                if (method === "recordParked" && read === "findByDocumentIdUnscoped") {
                    expect(log).toHaveBeenCalledWith(
                        "[Contract Auto Finalize] Failed to prepare manual review notification for doc-1",
                        expect.stringContaining(error.message),
                    );
                }
            },
        );
    });

    it("captures a branch settings failure without throwing or notifying", async () => {
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const error = new Error("branch settings unavailable");
        systemSettingService.getContractAutoFinalizeConfig.mockRejectedValue(error);

        await expect(service.recordTerminalFailure("doc-1", "PRE_SEND_RETRY_EXHAUSTED", 3)).resolves.toBeUndefined();

        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture).toHaveBeenCalledWith(error, {
            handled: true,
            operation: "contract-auto-finalize-scheduler:notify",
        });
        expect(log).toHaveBeenCalledTimes(1);
    });

    it("captures a parked notification send failure without throwing", async () => {
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const error = new Error("notification unavailable");
        notificationService.sendToBranchUsers.mockRejectedValue(error);

        await expect(service.recordParked("doc-1", "PROVIDER_STATE_UNFINISHED")).resolves.toBeUndefined();

        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture).toHaveBeenCalledWith(error, {
            handled: true,
            operation: "contract-auto-finalize-scheduler:notify",
        });
        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(
            "[Contract Auto Finalize] Failed to notify branch branch-1 about doc-1",
            expect.stringContaining(error.message),
        );
    });

    it("logs a string rejection from a parked notification send", async () => {
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        notificationService.sendToBranchUsers.mockRejectedValue("plain failure");

        await expect(service.recordParked("doc-1", "PROVIDER_STATE_UNFINISHED")).resolves.toBeUndefined();

        expect(log).toHaveBeenCalledTimes(1);
        expect(log).toHaveBeenCalledWith(
            "[Contract Auto Finalize] Failed to notify branch branch-1 about doc-1",
            "plain failure",
        );
    });

    it("fails closed when an eligible document has no authoritative branch", async () => {
        repository.findReviewStageContracts.mockResolvedValue([contract({ branchId: null })]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
        expect(repository.recordAutoFinalizeFailure).not.toHaveBeenCalled();
        expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
    });

    it("skips the run when the scheduler lease is not held", async () => {
        service = new ContractAutoFinalizeSchedulerService(
            { get: (key: string) => configValues[key] } as never,
            repository as never,
            documentJobService as never,
            notificationService as never,
            createSchedulerLeaseMock(false),
        );

        await service.autoFinalizeDueContracts();

        expect(repository.findReviewStageContracts).not.toHaveBeenCalled();
    });

    it("stops when the lease is lost mid-run", async () => {
        const schedulerLease = createSchedulerLeaseMock(false);
        schedulerLease.holdsLease.mockReturnValueOnce(true).mockReturnValueOnce(true);
        service = new ContractAutoFinalizeSchedulerService(
            { get: (key: string) => configValues[key] } as never,
            repository as never,
            documentJobService as never,
            notificationService as never,
            schedulerLease,
        );
        // No systemSettingService is wired above, so the scheduler falls back to
        // DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG (7-day grace). Push the end date
        // well past that grace window so this stays "due" regardless of the
        // configured default, keeping the test focused on lease-loss behavior.
        const pastGraceEndDate = isoDateInKorea(new Date(Date.now() - 10 * 24 * 60 * 60 * 1000));
        repository.findReviewStageContracts.mockResolvedValue([
            contract({ documentId: "doc-1", contractEndDate: pastGraceEndDate }),
            contract({ documentId: "doc-2", contractEndDate: pastGraceEndDate }),
        ]);

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledTimes(1);
        expect(documentJobService.enqueueFinalizeDocument).toHaveBeenCalledWith(
            expect.objectContaining({ documentId: "doc-1" }),
        );
    });

    it("skips disabled branches while enqueuing enabled branches", async () => {
        const disabled = contract({ documentId: "disabled", branchId: "branch-disabled" });
        const enabled = contract({ documentId: "enabled", branchId: "branch-enabled" });
        repository.findReviewStageContracts.mockResolvedValue([disabled, enabled]);
        systemSettingService.getContractAutoFinalizeConfig.mockImplementation(async (branchId: string) => ({
            enabled: branchId !== "branch-disabled",
            graceDays: 0,
            maxAttempts: 3,
        }));

        await service.autoFinalizeDueContracts();

        expect(documentJobService.enqueueFinalizeDocument.mock.calls.map(([input]) => input.documentId)).toEqual(["enabled"]);
        expect(systemSettingService.getContractAutoFinalizeConfig).toHaveBeenCalledTimes(2);
    });

    it("uses a branch max-attempts budget for terminal notifications", async () => {
        systemSettingService.getContractAutoFinalizeConfig.mockResolvedValue({ enabled: true, graceDays: 0, maxAttempts: 1 });
        repository.findByDocumentIdUnscoped.mockResolvedValue(documentRow());

        await service.recordTerminalFailure("doc-1", "vendor 500", 1);

        expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        expect(notificationService.sendToBranchUsers.mock.calls[0][2]).toContain("1회");
    });

    // A nightly job asks again before it sends.
    describe("findDueEndDate", () => {
        const today = isoDateInKorea();
        const tomorrow = isoDateInKorea(new Date(Date.now() + 24 * 60 * 60 * 1000));

        it("returns the date tonight's run would complete the contract with, without enqueueing", async () => {
            repository.findReviewStageContracts.mockResolvedValue([
                contract({ contractEndDate: today }),
            ]);

            await expect(service.findDueEndDate("doc-1")).resolves.toBe(today);

            expect(repository.findReviewStageContracts).toHaveBeenCalledWith("doc-1");
            expect(documentJobService.enqueueFinalizeDocument).not.toHaveBeenCalled();
        });

        it("follows the client record on the client's current contract", async () => {
            const clientEndDate = isoDateInKorea(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000));
            repository.findReviewStageContracts.mockResolvedValue([
                contract({ contractEndDate: today, clientEndDate, isCurrentContract: true }),
            ]);

            await expect(service.findDueEndDate("doc-1")).resolves.toBe(clientEndDate);
        });

        it.each([
            ["is no longer at a provider step", []],
            ["now ends later", [contract({ contractEndDate: tomorrow })]],
            ["expired", [contract({ expired: true })]],
        ])("returns null when the contract %s", async (_label, contracts) => {
            repository.findReviewStageContracts.mockResolvedValue(contracts);

            await expect(service.findDueEndDate("doc-1")).resolves.toBeNull();
        });

        it("returns null when the branch has turned auto-finalize off", async () => {
            systemSettingService.getContractAutoFinalizeConfig.mockResolvedValue({
                enabled: false, graceDays: 0, maxAttempts: 3,
            });
            repository.findReviewStageContracts.mockResolvedValue([contract()]);

            await expect(service.findDueEndDate("doc-1")).resolves.toBeNull();
        });

        it("returns null without a valid activation date", async () => {
            configValues["CONTRACT_AUTO_FINALIZE_SINCE"] = undefined;
            repository.findReviewStageContracts.mockResolvedValue([contract()]);

            await expect(service.findDueEndDate("doc-1")).resolves.toBeNull();
        });
    });
});
