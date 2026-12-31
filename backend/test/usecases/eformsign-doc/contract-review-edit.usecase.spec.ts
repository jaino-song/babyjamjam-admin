import { HttpException } from "@nestjs/common";

import { ContractReviewEditUsecase } from "application/usecases/eformsign-doc/contract-review-edit.usecase";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import {
    EformsignOperationAlreadyRunningError,
    EformsignOperationLockService,
    EformsignOperationLockUnavailableError,
} from "infrastructure/locking/eformsign-operation-lock.service";

const BRANCH_ID = "branch-1";
const DOCUMENT_ID = "doc-1";
const REVISION = 1_790_000_000_000;
const TARGET = { branchId: BRANCH_ID, documentId: DOCUMENT_ID };
const PRINCIPAL = { branchId: BRANCH_ID, branchRole: "manager", source: "http" } as never;

const FIELDS: Record<string, string> = {
    "서비스 비용": "1000000",
    "서비스 가격": "1000000",
    "정부지원금": "600000",
    "본인부담금": "400000",
    "제공인력 1 성명": "김제공",
};

const liveDocument = (
    overrides: {
        statusType?: string;
        stepType?: string;
        revision?: number;
        fields?: Record<string, string>;
    } = {},
) => ({
    id: DOCUMENT_ID,
    updated_date: overrides.revision ?? REVISION,
    current_status: {
        status_type: overrides.statusType ?? "070",
        step_type: overrides.stepType ?? "06",
    },
    fields: Object.entries(overrides.fields ?? FIELDS).map(([id, value]) => ({ id, value, type: "string" })),
});

const SAVED = liveDocument({
    statusType: "001",
    revision: REVISION + 1,
    fields: { ...FIELDS, "제공인력 1 성명": "박제공" },
});

const storedDocument = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    documentId: DOCUMENT_ID,
    documentKind: "contract",
    statusType: "070",
    stepType: "06",
    stepName: "제공기관 검토",
    expired: false,
    isVoided: false,
    clientId: 9,
    employeeScheduleId: null,
    ...overrides,
});

const contractRow = (documentId: string, voidedAt: Date | null = null) =>
    ({ documentId, documentKind: "contract", serviceRecordCaseId: null, templateId: "contract-template", voidedAt });

function build() {
    const eformsignService = {
        generateStaffCompletionOptions: jest.fn().mockResolvedValue({
            company: { id: "company" },
            layout: { lang_code: "ko", zoom: "0.75", viewer_toolbar: { "toolbar.save": "false" } },
            user: { access_token: "server-token" },
            mode: { type: "02", document_id: DOCUMENT_ID },
        }),
    };
    const headlessService = {
        dispatchReviewTempSave: jest.fn().mockResolvedValue({ ok: true, saveClicked: true, durationMs: 1 }),
        dispatchFinalize: jest.fn(),
    };
    const credentialBoundary = {
        withCredentials: jest.fn(async (_principal, _capability, operation) =>
            operation({ accessToken: "server-token", refreshToken: "server-refresh" })),
    };
    const eformsignClient = {
        getDocument: jest.fn().mockResolvedValueOnce(liveDocument()).mockResolvedValue(SAVED),
    };
    const repository = {
        findByDocumentId: jest.fn().mockResolvedValue(storedDocument()),
        findContractEndDatesByDocumentIds: jest.fn().mockResolvedValue(new Map()),
        findContractCandidatesByClientId: jest.fn().mockResolvedValue([contractRow(DOCUMENT_ID)]),
    };
    const assignmentGuard = { assertAssignedClient: jest.fn().mockResolvedValue({ scheduleId: 3 }) };
    const operationLock = {
        runExclusive: jest.fn(async (_key: string, work: (lease: unknown) => Promise<unknown>) =>
            work({ isHeld: () => true })),
    };
    const mirrorService = { syncDocument: jest.fn().mockResolvedValue(undefined) };
    const holidayCalendar = { forBranch: jest.fn().mockResolvedValue(KR_BUILTIN_CALENDAR) };
    const clientRepository = {
        findById: jest.fn().mockResolvedValue({ id: 9, endDate: new Date("2026-12-26T00:00:00Z"), eDocId: DOCUMENT_ID }),
    };
    const usecase = new ContractReviewEditUsecase(
        eformsignService as never,
        headlessService as never,
        credentialBoundary as never,
        eformsignClient as never,
        repository as never,
        assignmentGuard as never,
        operationLock as never,
        mirrorService as never,
        holidayCalendar as never,
        clientRepository as never,
    );
    return {
        clientRepository,
        usecase, eformsignService, headlessService, credentialBoundary, eformsignClient,
        repository, assignmentGuard, operationLock, mirrorService,
    };
}

const save = (
    usecase: ContractReviewEditUsecase,
    changes: Record<string, unknown> = { provider1Name: "박제공" },
    revision = REVISION,
) => usecase.save({ ...TARGET, revision, changes }, PRINCIPAL);

async function problemOf(promise: Promise<unknown>) {
    const error = await promise.then(
        () => { throw new Error("expected a refusal"); },
        (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HttpException);
    const body = (error as HttpException).getResponse() as {
        code: string;
        outcome: string;
        errors?: Array<{ pointer: string }>;
    };
    return { status: (error as HttpException).getStatus(), ...body };
}

async function runSave(promise: Promise<unknown>) {
    jest.useFakeTimers({ doNotFake: ["Date"] });
    try {
        const outcome = promise.then(() => "saved" as const, (error: unknown) => error);
        await jest.runAllTimersAsync();
        const settled = await outcome;
        if (settled !== "saved") throw settled;
        return settled;
    } finally {
        jest.useRealTimers();
    }
}

describe("ContractReviewEditUsecase", () => {
    // The card's status is computed from the end date, and that fails for a year without
    // holiday data, so such a date must never reach the document.
    describe("a new end date", () => {
        const WITH_END_DATE = { ...FIELDS, "계약 종료 년도": "26", "계약 종료 월": "12", "계약 종료 일": "14" };

        it.each(["2062-12-14", "2023-12-14"])("is refused in a year without holiday data (%s)", async (endDate) => {
            const { usecase, eformsignClient, headlessService } = build();
            eformsignClient.getDocument.mockReset().mockResolvedValue(liveDocument({ fields: WITH_END_DATE }));

            const problem = await problemOf(save(usecase, { contractEndDate: endDate }));

            expect(problem).toMatchObject({
                code: "VALIDATION_FAILED",
                errors: [{ pointer: "/changes/contractEndDate", code: "OUT_OF_RANGE" }],
            });
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it("is written in a supported year, even before its review window opens", async () => {
            const { usecase, eformsignClient, headlessService } = build();
            eformsignClient.getDocument.mockReset()
                .mockResolvedValueOnce(liveDocument({ fields: WITH_END_DATE }))
                .mockResolvedValue(liveDocument({
                    statusType: "001",
                    revision: REVISION + 1,
                    fields: { ...WITH_END_DATE, "계약 종료 년도": "27", "계약 종료 월": "12", "계약 종료 일": "15" },
                }));

            await runSave(save(usecase, { contractEndDate: "2027-12-15" }));

            expect(headlessService.dispatchReviewTempSave).toHaveBeenCalledTimes(1);
        });
    });

    describe("the lock it shares with finalize", () => {
        it("names itself as the holder, so a waiting finalize retries", async () => {
            const { usecase, operationLock } = build();

            await runSave(save(usecase));

            expect(operationLock.runExclusive)
                .toHaveBeenCalledWith("finalize:doc-1", expect.any(Function), "review-edit");
        });

        it("is refused while a finalize holds the document, and opens nothing", async () => {
            const { usecase, operationLock, headlessService, eformsignClient } = build();
            const lock = new EformsignOperationLockService(null);
            operationLock.runExclusive.mockImplementation(lock.runExclusive.bind(lock) as never);
            let release: () => void = () => undefined;
            const finalize = lock.runExclusive(
                "finalize:doc-1",
                () => new Promise<void>((resolve) => { release = resolve; }),
            );

            const problem = await problemOf(save(usecase));
            release();
            await finalize;

            expect(problem.code).toBe("DOCUMENT_FINALIZE_IN_PROGRESS");
            expect(eformsignClient.getDocument).not.toHaveBeenCalled();
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });
    });

    describe("read", () => {
        it("returns the live values and the vendor revision, reading as a finalize operator", async () => {
            const { usecase, credentialBoundary } = build();

            await expect(usecase.read(TARGET, PRINCIPAL)).resolves.toEqual({
                revision: REVISION,
                values: {
                    serviceCost: "1000000",
                    governmentSupport: "600000",
                    selfPayment: "400000",
                    provider1Name: "김제공",
                },
            });
            expect(credentialBoundary.withCredentials).toHaveBeenCalledWith(
                PRINCIPAL, "contract.finalize", expect.any(Function),
            );
        });

        it.each([
            ["another branch's or a purged document", null, "RESOURCE_NOT_FOUND"],
            ["a service record", storedDocument({ documentKind: "service_record_snapshot" }), "REQUEST_CONFLICT"],
            ["a voided contract", storedDocument({ isVoided: true }), "REQUEST_CONFLICT"],
            ["an expired contract", storedDocument({ expired: true }), "REQUEST_CONFLICT"],
            ["a completed contract", storedDocument({ statusType: "003" }), "REQUEST_CONFLICT"],
            ["a rejected contract", storedDocument({ statusType: "071" }), "REQUEST_CONFLICT"],
            ["an unassigned contract", storedDocument({ clientId: null }), "REQUEST_CONFLICT"],
            ["a contract still with the customer", storedDocument({ statusType: "060", stepType: "05", stepName: "이용자" }), "REQUEST_CONFLICT"],
        ])("refuses %s before any vendor call", async (_label, stored, code) => {
            const { usecase, repository, credentialBoundary } = build();
            repository.findByDocumentId.mockResolvedValue(stored);

            await expect(problemOf(usecase.read(TARGET, PRINCIPAL))).resolves.toMatchObject({ code });
            expect(repository.findByDocumentId).toHaveBeenCalledWith(BRANCH_ID, DOCUMENT_ID);
            expect(credentialBoundary.withCredentials).not.toHaveBeenCalled();
        });

        it("refuses a contract that shows 서명 완료 because its review window is not open", async () => {
            const { usecase, repository, credentialBoundary } = build();
            repository.findContractEndDatesByDocumentIds.mockResolvedValue(new Map([[DOCUMENT_ID, "2026-12-30"]]));
            jest.useFakeTimers({ now: new Date("2026-06-01T00:00:00.000Z") });

            try {
                await expect(problemOf(usecase.read(TARGET, PRINCIPAL))).resolves.toMatchObject({
                    code: "REQUEST_CONFLICT",
                });
                expect(credentialBoundary.withCredentials).not.toHaveBeenCalled();
            } finally {
                jest.useRealTimers();
            }
        });

        it("refuses when the client's assignment is another schedule", async () => {
            const { usecase, repository } = build();
            repository.findByDocumentId.mockResolvedValue(storedDocument({ employeeScheduleId: 4 }));

            await expect(problemOf(usecase.read(TARGET, PRINCIPAL))).resolves.toMatchObject({
                code: "REQUEST_CONFLICT",
            });
        });

        it.each([
            ["060", "05"], ["001", "00"], ["001", "05"], ["003", "06"],
        ])("refuses a live status %s at step %s", async (statusType, stepType) => {
            const { usecase, eformsignClient } = build();
            eformsignClient.getDocument.mockReset().mockResolvedValue(liveDocument({ statusType, stepType }));

            await expect(problemOf(usecase.read(TARGET, PRINCIPAL))).resolves.toMatchObject({
                code: "REQUEST_CONFLICT",
            });
        });

        it("accepts a document already temp-saved once (001/06)", async () => {
            const { usecase, eformsignClient, repository } = build();
            eformsignClient.getDocument.mockReset().mockResolvedValue(SAVED);
            repository.findByDocumentId.mockResolvedValue(storedDocument({ statusType: "001" }));

            await expect(usecase.read(TARGET, PRINCIPAL)).resolves.toMatchObject({ revision: REVISION + 1 });
        });
    });

    describe("save", () => {
        it("temp-saves only the changed fields under the finalize lock, then refreshes the mirror", async () => {
            const { usecase, headlessService, operationLock, mirrorService } = build();

            await expect(runSave(save(usecase, { provider1Name: "박제공", serviceCost: "1000000" })))
                .resolves.toBe("saved");

            expect(operationLock.runExclusive).toHaveBeenCalledWith(`finalize:${DOCUMENT_ID}`, expect.any(Function), "review-edit");
            expect(headlessService.dispatchReviewTempSave).toHaveBeenCalledWith({
                documentId: DOCUMENT_ID,
                documentOption: {
                    company: { id: "company" },
                    layout: { lang_code: "ko", zoom: "0.75" },
                    user: { access_token: "server-token" },
                    mode: { type: "02", document_id: DOCUMENT_ID },
                    prefill: { fields: [{ id: "제공인력 1 성명", value: "박제공" }] },
                },
            });
            expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
            expect(mirrorService.syncDocument).toHaveBeenCalledWith(
                DOCUMENT_ID,
                PRINCIPAL,
                expect.objectContaining({ force: true, suppressOutboundAutomation: true }),
            );
        });

        it("returns 409 and writes nothing when the document moved on since the read", async () => {
            const { usecase, headlessService } = build();

            await expect(problemOf(save(usecase, undefined, REVISION - 1))).resolves.toMatchObject({
                status: 409, code: "REQUEST_STALE", outcome: "NOT_APPLIED",
            });
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it.each([
            ["a field outside the allowlist", { customerName: "다른 이름" }, "/changes/customerName"],
            ["amounts that do not add up", { serviceCost: "1" }, "/changes/serviceCost"],
            ["no changed value", { provider1Name: "김제공" }, "/changes"],
        ])("rejects %s without opening the editor", async (_label, changes, pointer) => {
            const { usecase, headlessService } = build();

            const problem = await problemOf(save(usecase, changes));

            expect(problem).toMatchObject({ status: 400, code: "VALIDATION_FAILED" });
            expect(problem.errors?.map((error) => error.pointer)).toEqual([pointer]);
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it.each([
            ["the value did not change", liveDocument({ statusType: "001" })],
            ["the document left the review step", liveDocument({ statusType: "003", fields: { ...FIELDS, "제공인력 1 성명": "박제공" } })],
        ])("reports an unconfirmed save when %s", async (_label, after) => {
            const { usecase, eformsignClient, mirrorService } = build();
            eformsignClient.getDocument.mockReset()
                .mockResolvedValueOnce(liveDocument())
                .mockResolvedValue(after);

            await expect(problemOf(runSave(save(usecase)))).resolves.toMatchObject({
                status: 502, code: "DISPATCH_UNCERTAIN", outcome: "UNKNOWN",
            });
            expect(mirrorService.syncDocument).toHaveBeenCalled();
        });

        it("trusts the read-back over a lost SDK callback", async () => {
            const { usecase, headlessService } = build();
            headlessService.dispatchReviewTempSave.mockResolvedValue({
                ok: false, saveClicked: true, reason: "timeout", durationMs: 1,
            });

            await expect(runSave(save(usecase))).resolves.toBe("saved");
        });

        it("reports nothing written when 임시 저장 was never clicked", async () => {
            const { usecase, headlessService, eformsignClient } = build();
            headlessService.dispatchReviewTempSave.mockResolvedValue({
                ok: false, saveClicked: false, reason: "error", durationMs: 1,
            });

            await expect(problemOf(save(usecase))).resolves.toMatchObject({
                code: "DEPENDENCY_UNAVAILABLE", outcome: "NOT_APPLIED",
            });
            expect(eformsignClient.getDocument).toHaveBeenCalledTimes(1);
        });

        it("refuses when the stored recipients are not allowed", async () => {
            const { usecase, headlessService } = build();
            headlessService.dispatchReviewTempSave.mockRejectedValue(new OutboundRecipientBlockedError("blocked"));

            await expect(problemOf(save(usecase))).resolves.toMatchObject({ code: "ACCESS_DENIED" });
        });

        it.each([
            [new EformsignOperationAlreadyRunningError(), "DOCUMENT_FINALIZE_IN_PROGRESS"],
            [new EformsignOperationLockUnavailableError("no lock"), "DOCUMENT_LOCK_UNAVAILABLE"],
        ])("refuses while the document lock cannot be taken", async (lockError, code) => {
            const { usecase, operationLock, headlessService } = build();
            operationLock.runExclusive.mockRejectedValue(lockError);

            await expect(problemOf(save(usecase))).resolves.toMatchObject({ code });
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it("does not open the editor once the lock was lost", async () => {
            const { usecase, operationLock, headlessService } = build();
            operationLock.runExclusive.mockImplementation(async (_key, work) => work({ isHeld: () => false }));

            await expect(problemOf(save(usecase))).resolves.toMatchObject({ code: "DOCUMENT_LOCK_LOST" });
            expect(headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });
    });

    describe("syncing the client's end date", () => {
        const SIGNED = {
            ...FIELDS,
            "서비스 기간": "2026-12-01 ~ 2026-12-28",
            "계약 시작 년도": "26", "계약 시작 월": "12", "계약 시작 일": "01",
            "계약 종료 년도": "26", "계약 종료 월": "12", "계약 종료 일": "28",
        };
        const SYNCED = { ...SIGNED, "서비스 기간": "2026-12-01 ~ 2026-12-26", "계약 종료 일": "26" };

        async function sync(built: ReturnType<typeof build>) {
            jest.useFakeTimers({ doNotFake: ["Date"] });
            try {
                const outcome = built.usecase.syncEndDate(TARGET, PRINCIPAL).then(
                    (value) => ({ value }), (error: unknown) => ({ error }),
                );
                await jest.runAllTimersAsync();
                return await outcome as { value?: string; error?: HttpException };
            } finally {
                jest.useRealTimers();
            }
        }
        const withLive = (fields: Record<string, string>, overrides: Parameters<typeof liveDocument>[0] = {}) => {
            const built = build();
            built.eformsignClient.getDocument.mockReset()
                .mockResolvedValueOnce(liveDocument({ ...overrides, fields }))
                .mockResolvedValue(liveDocument({ statusType: "001", revision: REVISION + 1, fields: SYNCED }));
            return built;
        };

        it("writes the end date and the end of the service period, whatever the review window says", async () => {
            const built = withLive(SIGNED);
            // Signed today, ending far in the future: the card shows 서명 완료, not 검토 필요.
            built.repository.findContractEndDatesByDocumentIds.mockResolvedValue(new Map([[DOCUMENT_ID, "2099-12-28"]]));

            await expect(sync(built)).resolves.toEqual({ value: "applied" });

            const [option] = built.headlessService.dispatchReviewTempSave.mock.calls[0];
            const written = JSON.stringify(option);
            expect(written).toContain("2026-12-01 ~ 2026-12-26");
            expect(written).toContain("계약 종료 일");
            expect(written).not.toContain("계약 시작 일");
            expect(built.headlessService.dispatchFinalize).not.toHaveBeenCalled();
            expect(built.operationLock.runExclusive).toHaveBeenCalledWith(
                `finalize:${DOCUMENT_ID}`, expect.any(Function), expect.anything(),
            );
        });

        it("reads the client's date under the document lock", async () => {
            const built = withLive(SIGNED);
            built.operationLock.runExclusive.mockImplementation(async (_key, work) => {
                expect(built.clientRepository.findById).not.toHaveBeenCalled();
                return work({ isHeld: () => true });
            });
            await sync(built);
            expect(built.clientRepository.findById).toHaveBeenCalledTimes(1);
        });

        it("saves nothing when the document already holds the date", async () => {
            const built = withLive(SYNCED);
            await expect(sync(built)).resolves.toEqual({ value: "unchanged" });
            expect(built.headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it.each([
            ["is completed", { live: { statusType: "003", stepType: "00" } }],
            ["waits for the customer", { live: { statusType: "060", stepType: "05" } }],
            ["was voided", { stored: { isVoided: true } }],
            ["is still linked but no longer the newest", { newer: contractRow("newer-doc") }],
            ["is still linked while the newest was voided", { newer: contractRow("newer-doc", new Date()) }],
        ])("leaves a contract alone that %s", async (_name, change: {
            live?: { statusType: string; stepType: string };
            stored?: Record<string, unknown>;
            newer?: ReturnType<typeof contractRow>;
        }) => {
            const built = withLive(SIGNED, change.live);
            if (change.stored) built.repository.findByDocumentId.mockResolvedValue(storedDocument(change.stored));
            if (change.newer) {
                built.repository.findContractCandidatesByClientId
                    .mockResolvedValue([change.newer, contractRow(DOCUMENT_ID)]);
            }
            await expect(sync(built)).resolves.toEqual({ value: "not_applicable" });
            expect(built.headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it("writes the newest contract even when the client still points at an older one", async () => {
            const built = withLive(SIGNED);
            built.clientRepository.findById.mockResolvedValue({
                id: 9, endDate: new Date("2026-12-26T00:00:00Z"), eDocId: "older-doc",
            });
            built.repository.findContractCandidatesByClientId
                .mockResolvedValue([contractRow(DOCUMENT_ID), contractRow("older-doc")]);
            await expect(sync(built)).resolves.toEqual({ value: "applied" });
        });

        it("refuses an end date before the contract's start and saves nothing", async () => {
            const built = withLive({ ...SIGNED, "서비스 기간": "2026-12-27 ~ 2026-12-28", "계약 시작 일": "27" });
            const { error } = await sync(built);
            expect(error?.getResponse()).toMatchObject({ code: "CONTRACT_END_DATE_BEFORE_START" });
            expect(built.headlessService.dispatchReviewTempSave).not.toHaveBeenCalled();
        });

        it("keeps a service period that is not two dates and still writes the end date", async () => {
            const built = withLive({ ...SIGNED, "서비스 기간": "협의" });
            await sync(built);
            const written = JSON.stringify(built.headlessService.dispatchReviewTempSave.mock.calls[0]);
            expect(written).toContain("계약 종료 일");
            expect(written).not.toContain("~ 2026-12-26");
        });

        it("reports an unreachable eformsign as a dependency problem", async () => {
            const built = build();
            built.eformsignClient.getDocument.mockReset().mockRejectedValue(new Error("ECONNREFUSED"));
            const { error } = await sync(built);
            expect(error?.getResponse()).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
        });
    });
});
