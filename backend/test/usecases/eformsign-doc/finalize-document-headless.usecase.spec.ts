import { createHash } from "node:crypto";
import { Logger } from "@nestjs/common";
import {
    staffCompletionEndBeforeStartException,
    type EformsignDocumentWorkflowState,
} from "application/services/eformsign.service";
import { FinalizeDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/finalize-document-headless.usecase";
import {
    EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER,
    EformsignOperationAlreadyRunningError,
    EformsignOperationLockService,
} from "infrastructure/locking/eformsign-operation-lock.service";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";

const RECOVERY_NONE = { action: "NONE", retry: { mode: "NEVER" } } as const;
const RECOVERY_CHECK_STATUS = { action: "CHECK_STATUS", retry: { mode: "NEVER" } } as const;

const TEST_PRINCIPAL = {
    userId: "test-user",
    branchId: "branch-1",
    globalRole: "owner",
    branchRole: "owner",
} as const;

function createCredentialBoundary() {
    return {
        withCredentials: jest.fn(async (
            _principal: unknown,
            _capability: unknown,
            operation: (credentials: { accessToken: string; refreshToken: string }) => unknown,
        ) => operation({ accessToken: "access-token", refreshToken: "refresh-token" })),
    };
}

describe("FinalizeDocumentHeadlessUsecase", () => {
    it("does not start a second finalization for the same document", async () => {
        const headlessService = { dispatchFinalize: jest.fn() };
        const credentialBoundary = createCredentialBoundary();
        const operationLock = {
            runExclusive: jest.fn().mockRejectedValue(new EformsignOperationAlreadyRunningError()),
        };
        const usecase = new FinalizeDocumentHeadlessUsecase(
            { generateStaffDocumentOptions: jest.fn(), fetchDocumentStatusCode: jest.fn() } as never,
            headlessService as never,
            credentialBoundary as never,
            { emit: jest.fn() } as never,
            operationLock as never,
        );

        await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "operation_in_progress",
            fallbackHint: "manual_check",
            code: "DOCUMENT_FINALIZE_IN_PROGRESS",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));
        expect(credentialBoundary.withCredentials).not.toHaveBeenCalled();
        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
    });
    it.each([
        ["a 문서 수정", EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER, true],
        ["another finalize", undefined, undefined],
    ])("says when the document is held by %s", async (_label, holder, heldByReviewEdit) => {
        const headlessService = { dispatchFinalize: jest.fn() };
        const lock = new EformsignOperationLockService(null);
        let release: () => void = () => undefined;
        const holding = lock.runExclusive(
            "finalize:doc-1",
            () => new Promise<void>((resolve) => { release = resolve; }),
            holder,
        );
        const usecase = new FinalizeDocumentHeadlessUsecase(
            {} as never,
            headlessService as never,
            createCredentialBoundary() as never,
            { emit: jest.fn() } as never,
            lock,
        );

        const result = await usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
        release();
        await holding;

        expect(result).toMatchObject({ ok: false, reason: "operation_in_progress", outcome: "NOT_APPLIED" });
        expect((result as { heldByReviewEdit?: boolean }).heldByReviewEdit).toBe(heldByReviewEdit);
        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it("finalizes a service record without requiring an end-date prefill", async () => {
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
        };
        const headlessService = {
            dispatchFinalize: jest.fn().mockResolvedValue({
                ok: true,
                durationMs: 640,
            }),
        };
        const credentialBoundary = createCredentialBoundary();
        const progressService = {
            emit: jest.fn(),
        };
        const documentMirrorService = {
            syncDocument: jest.fn().mockResolvedValue({ status: "synced" }),
        };

        const usecase = new FinalizeDocumentHeadlessUsecase(
            eformsignService as never,
            headlessService as never,
            credentialBoundary as never,
            progressService as never,
            undefined,
            documentMirrorService as never,
        );

        await expect(usecase.execute({
            documentId: "service-record-1",
            progressId: "progress-1",
        }, TEST_PRINCIPAL)).resolves.toEqual({
            ok: true,
            completed: true,
            durationMs: 640,
        });

        expect(eformsignService.generateStaffCompletionOptions).toHaveBeenCalledWith(
            "service-record-1",
            "access-token",
            "refresh-token",
            undefined,
            undefined,
        );
        expect(headlessService.dispatchFinalize).toHaveBeenCalledWith({
            documentOption: { mode: { type: "02" } },
            documentId: "service-record-1",
            onProgress: expect.any(Function),
        });
        expect(documentMirrorService.syncDocument).toHaveBeenCalledWith(
            "service-record-1",
            {
                branchId: "branch-1",
                globalRole: "owner",
                branchRole: "owner",
                userId: "test-user",
            },
            {
                force: true,
                publishChangeReason: "mirror:finalize",
                suppressOutboundAutomation: true,
                strictCompletionReconciliation: true,
            },
        );
    });

    it("passes prefillAmounts to the staff completion options", async () => {
        const prefillAmounts = {
            fullPrice: 1015000, grant: 812000, actualPrice: 203000, servicePeriod: "20261005 ~ 20261014",
        };
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
        };
        const headlessService = {
            dispatchFinalize: jest.fn().mockResolvedValue({ ok: true, durationMs: 10 }),
        };
        const usecase = new FinalizeDocumentHeadlessUsecase(
            eformsignService as never,
            headlessService as never,
            createCredentialBoundary() as never,
            { emit: jest.fn() } as never,
            undefined,
            { syncDocument: jest.fn().mockResolvedValue({ status: "synced" }) } as never,
        );

        await usecase.execute({
            documentId: "service-record-1",
            prefillEndDate: "2026-10-14",
            prefillAmounts,
        }, TEST_PRINCIPAL);

        expect(eformsignService.generateStaffCompletionOptions).toHaveBeenCalledWith(
            "service-record-1",
            "access-token",
            "refresh-token",
            "2026-10-14",
            prefillAmounts,
        );
    });

    it("retries a post-finalize mirror failure without changing the confirmed vendor result", async () => {
        jest.useFakeTimers();
        const documentMirrorService = {
            syncDocument: jest.fn()
                .mockRejectedValueOnce(new Error("PDF not ready"))
                .mockResolvedValueOnce({ status: "synced" }),
        };
        const usecase = new FinalizeDocumentHeadlessUsecase(
            {
                generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
            } as never,
            {
                dispatchFinalize: jest.fn().mockResolvedValue({
                    ok: true,
                    durationMs: 640,
                    gateOutcome: "request-send-clicked",
                }),
            } as never,
            createCredentialBoundary() as never,
            { emit: jest.fn() } as never,
            undefined,
            documentMirrorService as never,
        );

        await expect(usecase.execute({ documentId: "doc-retry" }, TEST_PRINCIPAL)).resolves.toEqual({
            ok: true,
            completed: true,
            durationMs: 640,
        });
        await jest.runAllTimersAsync();

        expect(documentMirrorService.syncDocument).toHaveBeenCalledTimes(2);
    });

    describe("when the run succeeds on the success latch", () => {
        /**
         * The latch exit stops at the SDK callback without necessarily having
         * clicked the popup 전송 that submits. Since the callback's completion
         * code is inferred rather than documented, this path must not be able to
         * report a completion eformsign never performed.
         */
        function buildUsecase(gateOutcome: string | undefined, fetchDocumentStatusCode: jest.Mock) {
            const eformsignService = {
                generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
                fetchDocumentStatusCode,
            };
            const headlessService = {
                dispatchFinalize: jest.fn().mockResolvedValue({
                    ok: true,
                    durationMs: 900,
                    ...(gateOutcome ? { gateOutcome } : {}),
                }),
            };
            return new FinalizeDocumentHeadlessUsecase(
                eformsignService as never,
                headlessService as never,
                createCredentialBoundary() as never,
                { emit: jest.fn() } as never,
            );
        }

        it("rejects the run when eformsign has not actually completed the document", async () => {
            // The incident shape: the SDK said success, the popup 전송 was never
            // clicked, and the document sat at 070 (제공기관 검토) untouched.
            jest.useFakeTimers();
            const usecase = buildUsecase("success-latched", jest.fn().mockResolvedValue("070"));

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    reason: "eformsign reported success without submitting the document",
                    fallbackHint: "iframe",
                    code: "DOCUMENT_FINALIZE_UNCONFIRMED",
                    outcome: "UNKNOWN",
                    recovery: RECOVERY_CHECK_STATUS,
                }),
            );
        });

        it("accepts the run when eformsign confirms the document completed", async () => {
            const usecase = buildUsecase("success-latched", jest.fn().mockResolvedValue("003"));

            await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL)).resolves.toEqual({
                ok: true,
                completed: true,
                durationMs: 900,
            });
        });

        it("waits for a delayed vendor completion before rejecting a latched success", async () => {
            jest.useFakeTimers();
            const fetchDocumentStatusCode = jest.fn()
                .mockResolvedValueOnce("070")
                .mockResolvedValueOnce("072");
            const usecase = buildUsecase("success-latched", fetchDocumentStatusCode);

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual({
                ok: true,
                completed: true,
                durationMs: 900,
            });
            expect(fetchDocumentStatusCode).toHaveBeenCalledTimes(2);
        });

        it("retries an unreadable vendor response before requiring a manual check", async () => {
            jest.useFakeTimers();
            const fetchDocumentStatusCode = jest.fn()
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce("072");
            const usecase = buildUsecase("success-latched", fetchDocumentStatusCode);

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual({
                ok: true,
                completed: true,
                durationMs: 900,
            });
            expect(fetchDocumentStatusCode).toHaveBeenCalledTimes(2);
        });

        it("asks for a manual check when the vendor status cannot be read", async () => {
            jest.useFakeTimers();
            const usecase = buildUsecase("success-latched", jest.fn().mockResolvedValue(undefined));

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    fallbackHint: "manual_check",
                    code: "DOCUMENT_FINALIZE_UNCONFIRMED",
                    outcome: "UNKNOWN",
                    recovery: RECOVERY_CHECK_STATUS,
                }),
            );
        });

        it("trusts a run that clicked the popup 전송 without consulting the vendor", async () => {
            const fetchDocumentStatusCode = jest.fn();
            const usecase = buildUsecase("request-send-clicked", fetchDocumentStatusCode);

            await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL)).resolves.toEqual({
                ok: true,
                completed: true,
                durationMs: 900,
            });
            expect(fetchDocumentStatusCode).not.toHaveBeenCalled();
        });
    });

    describe("when the run fails after 전송 was clicked", () => {
        /**
         * The gate emits "creating" on the 전송 click, so these runs sit on an
         * unknown side of the submit. Which fallback they earn depends entirely
         * on what eformsign says the document's status actually is.
         */
        function buildUsecase(
            fetchDocumentStatusCode: jest.Mock,
            reachedSend = true,
            fetchDocumentWorkflowState?: jest.Mock,
            sdkReportedSent = false,
        ) {
            const eformsignService = {
                generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
                fetchDocumentStatusCode,
                ...(fetchDocumentWorkflowState ? { fetchDocumentWorkflowState } : {}),
            };
            const headlessService = {
                dispatchFinalize: jest.fn().mockImplementation(async ({ onProgress }) => {
                    onProgress?.("client-started");
                    if (reachedSend) onProgress?.("creating");
                    if (sdkReportedSent) onProgress?.("sent");
                    return { ok: false, reason: "gate timeout", durationMs: 31_000 };
                }),
            };
            const progressService = { emit: jest.fn() };

            return {
                progressService,
                usecase: new FinalizeDocumentHeadlessUsecase(
                    eformsignService as never,
                    headlessService as never,
                    createCredentialBoundary() as never,
                    progressService as never,
                ),
            };
        }

        it("reports success when eformsign shows the document already completed", async () => {
            // 072 = doc_accept_reviewer: the finalize landed, only the SDK
            // callback went missing.
            const { usecase, progressService } = buildUsecase(jest.fn().mockResolvedValue("072"));

            await expect(usecase.execute({ documentId: "doc-1", progressId: "p-1" }, TEST_PRINCIPAL)).resolves.toEqual({
                ok: true,
                completed: true,
                durationMs: 31_000,
            });
            expect(progressService.emit).toHaveBeenCalledWith("p-1", "sent");
        });

        it("reports an advanced-but-incomplete provider step distinctly", async () => {
            const fetchDocumentStatusCode = jest.fn();
            const fetchDocumentWorkflowState = jest.fn()
                .mockResolvedValueOnce({
                    statusCode: "060",
                    stepType: "05",
                    stepIndex: "3",
                    stepName: "제공기관 확인",
                })
                .mockResolvedValueOnce({
                    statusCode: "070",
                    stepType: "06",
                    stepIndex: "4",
                    stepName: "제공기관 검토",
                });
            const { usecase, progressService } = buildUsecase(
                fetchDocumentStatusCode,
                true,
                fetchDocumentWorkflowState,
                true,
            );

            await expect(usecase.execute({ documentId: "doc-1", progressId: "p-1" }, TEST_PRINCIPAL))
                .resolves.toEqual({ ok: true, completed: false, durationMs: 31_000 });
            expect(fetchDocumentStatusCode).not.toHaveBeenCalled();
            expect(fetchDocumentWorkflowState).toHaveBeenCalledTimes(2);
            expect(progressService.emit).not.toHaveBeenCalledWith("p-1", "sent");
        });

        /**
         * The dispatch boundary keys its business key on the local row's
         * updatedDate, so an advanced document whose projection still names the
         * consumed generation refuses the very next click as
         * "dispatch_already_accepted". The refresh must therefore be awaited
         * before the caller is told to come back and finish the step.
         */
        it("refreshes the local projection before returning an advanced step", async () => {
            const fetchDocumentWorkflowState = jest.fn()
                .mockResolvedValueOnce({
                    statusCode: "060",
                    stepType: "05",
                    stepIndex: "3",
                    stepName: "제공기관 확인",
                })
                .mockResolvedValueOnce({
                    statusCode: "070",
                    stepType: "06",
                    stepIndex: "4",
                    stepName: "제공기관 검토",
                });
            const documentMirrorService = {
                syncDocument: jest.fn().mockResolvedValue({ status: "synced" }),
            };
            const usecase = new FinalizeDocumentHeadlessUsecase(
                {
                    generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
                    fetchDocumentStatusCode: jest.fn(),
                    fetchDocumentWorkflowState,
                } as never,
                {
                    dispatchFinalize: jest.fn().mockImplementation(async ({ onProgress }) => {
                        onProgress?.("client-started");
                        onProgress?.("creating");
                        return { ok: false, reason: "gate timeout", durationMs: 31_000 };
                    }),
                } as never,
                createCredentialBoundary() as never,
                { emit: jest.fn() } as never,
                undefined,
                documentMirrorService as never,
            );

            await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL))
                .resolves.toEqual({ ok: true, completed: false, durationMs: 31_000 });
            // Awaited, not queued: asserting after the call resolves would pass
            // for a fire-and-forget sync too.
            expect(documentMirrorService.syncDocument).toHaveBeenCalledTimes(1);
            expect(documentMirrorService.syncDocument).toHaveBeenCalledWith(
                "doc-1",
                expect.anything(),
                expect.objectContaining({ force: true }),
            );
        });

        it("treats a terminal rejection as failure instead of workflow advancement", async () => {
            const fetchDocumentWorkflowState = jest.fn()
                .mockResolvedValueOnce({
                    statusCode: "070",
                    stepType: "06",
                    stepIndex: "4",
                    stepName: "제공기관 검토",
                })
                .mockResolvedValueOnce({
                    statusCode: "071",
                    stepType: "06",
                    stepIndex: "4",
                    stepName: "검토 반려",
                });
            const { usecase, progressService } = buildUsecase(
                jest.fn(),
                true,
                fetchDocumentWorkflowState,
            );

            await expect(usecase.execute({ documentId: "doc-1", progressId: "p-1" }, TEST_PRINCIPAL))
                .resolves.toEqual(expect.objectContaining({
                    ok: false,
                    reason: "eformsign_terminal_failure",
                    fallbackHint: "manual_check",
                    code: "EFORMSIGN_TERMINAL_FAILURE",
                    outcome: "FAILED",
                    recovery: RECOVERY_NONE,
                }));
            expect(progressService.emit).not.toHaveBeenCalledWith("p-1", "sent");
        });

        it("requires a manual check when a send was attempted but the step remains pending", async () => {
            // 070 = doc_request_reviewer: still awaiting provider review. The
            // send click already happened, so reopening the iframe could send a
            // duplicate document and is never a safe fallback.
            jest.useFakeTimers();
            const { usecase } = buildUsecase(jest.fn().mockResolvedValue("070"));

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    fallbackHint: "manual_check",
                    code: "DOCUMENT_FINALIZE_UNCONFIRMED",
                    outcome: "UNKNOWN",
                    recovery: RECOVERY_CHECK_STATUS,
                }),
            );
        });

        it("asks for a manual check when the vendor status cannot be read", async () => {
            jest.useFakeTimers();
            const { usecase } = buildUsecase(jest.fn().mockRejectedValue(new Error("502 Bad Gateway")));

            const result = usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();

            await expect(result).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    fallbackHint: "manual_check",
                    code: "DOCUMENT_FINALIZE_UNCONFIRMED",
                    outcome: "UNKNOWN",
                    recovery: RECOVERY_CHECK_STATUS,
                }),
            );
        });

        it("keeps a thrown SDK error on manual check after the send callback", async () => {
            const headlessService = {
                dispatchFinalize: jest.fn().mockImplementation(async ({ onProgress }) => {
                    await onProgress?.("creating");
                    throw new Error("headless SDK disconnected");
                }),
            };
            const usecase = new FinalizeDocumentHeadlessUsecase(
                { generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }) } as never,
                headlessService as never,
                createCredentialBoundary() as never,
                { emit: jest.fn() } as never,
            );

            await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL)).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    reason: "headless SDK disconnected",
                    fallbackHint: "manual_check",
                    code: "DOCUMENT_FINALIZE_FAILED",
                    outcome: "NOT_APPLIED",
                    recovery: RECOVERY_NONE,
                }),
            );
        });

        it("does not consult the vendor when the run never reached 전송", async () => {
            const fetchDocumentStatusCode = jest.fn();
            const { usecase } = buildUsecase(fetchDocumentStatusCode, false);

            await expect(usecase.execute({ documentId: "doc-1" }, TEST_PRINCIPAL)).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    fallbackHint: "iframe",
                    code: "DOCUMENT_FINALIZE_FAILED",
                    outcome: "NOT_APPLIED",
                    recovery: RECOVERY_NONE,
                }),
            );
            expect(fetchDocumentStatusCode).not.toHaveBeenCalled();
        });
    });
});

/**
 * 040 (doc_request_revoke) is a cancellation REQUEST, not progress and not an ending. It is
 * deliberately non-terminal (a later 060 must still land), so finalize has to handle it by
 * name: a status that merely changed from the starting one must not read as "advanced".
 */
describe("FinalizeDocumentHeadlessUsecase revoke-requested documents", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    const STEP_070 = { statusCode: "070", stepType: "06", stepIndex: "4", stepName: "제공기관 검토" };

    function build(options: {
        workflowStates?: Array<Record<string, string>>;
        statusCodes?: string[];
        localStatusType?: string;
    }) {
        const fetchDocumentWorkflowState = options.workflowStates
            ? options.workflowStates.reduce(
                (mock, state) => mock.mockResolvedValueOnce(state),
                jest.fn(),
            )
            : undefined;
        const fetchDocumentStatusCode = (options.statusCodes ?? []).reduce(
            (mock, code) => mock.mockResolvedValueOnce(code),
            jest.fn(),
        );
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
            fetchDocumentStatusCode,
            ...(fetchDocumentWorkflowState ? { fetchDocumentWorkflowState } : {}),
        };
        const headlessService = {
            dispatchFinalize: jest.fn().mockImplementation(async ({ onProgress }) => {
                onProgress?.("client-started");
                onProgress?.("creating");
                return { ok: false, reason: "gate timeout", durationMs: 31_000 };
            }),
        };
        const dispatchBoundary = {
            claim: jest.fn().mockResolvedValue({
                disposition: "claimed",
                intent: { id: "intent-1", branchId: "branch-1" },
            }),
            markAccepted: jest.fn().mockResolvedValue(null),
            markUncertain: jest.fn().mockResolvedValue(null),
            releaseBeforeSend: jest.fn().mockResolvedValue(null),
        };
        const repository = {
            findByDocumentId: jest.fn().mockResolvedValue({
                id: 42,
                documentId: "doc-1",
                documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                clientId: 7,
                employeeScheduleId: null,
                templateId: "template-1",
                statusType: options.localStatusType ?? "070",
                expired: false,
                updatedDate: new Date("2026-10-01T00:00:00.000Z"),
            }),
        };
        const assignmentGuard = { assertAssignedClient: jest.fn().mockResolvedValue({ scheduleId: 1 }) };
        const progressService = { emit: jest.fn() };
        return {
            headlessService,
            dispatchBoundary,
            progressService,
            eformsignService,
            usecase: new FinalizeDocumentHeadlessUsecase(
                eformsignService as never,
                headlessService as never,
                createCredentialBoundary() as never,
                progressService as never,
                undefined,
                undefined,
                repository as never,
                assignmentGuard as never,
                dispatchBoundary as never,
            ),
        };
    }

    async function run(usecase: FinalizeDocumentHeadlessUsecase) {
        jest.useFakeTimers();
        const result = usecase.execute({ documentId: "doc-1", branchId: "branch-1", progressId: "p-1" }, TEST_PRINCIPAL);
        await jest.runAllTimersAsync();
        return result;
    }

    it("does not report a send timeout followed by vendor 040 as an advanced finalize", async () => {
        // Same step metadata, only the status code moved 070 -> 040: before this fix the
        // status change alone read as advancement.
        const { usecase, dispatchBoundary, progressService } = build({
            workflowStates: [STEP_070, ...Array.from({ length: 6 }, () => ({ ...STEP_070, statusCode: "040" }))],
        });

        const result = await run(usecase);

        expect(result).toEqual(expect.objectContaining({
            ok: false,
            reason: "eformsign_revoke_requested",
            fallbackHint: "manual_check",
            code: "DOCUMENT_FINALIZE_UNCONFIRMED",
            outcome: "UNKNOWN",
            recovery: RECOVERY_CHECK_STATUS,
        }));
        expect(result).not.toHaveProperty("completed");
        expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
        expect(dispatchBoundary.markUncertain).toHaveBeenCalledTimes(1);
        expect(progressService.emit).not.toHaveBeenCalledWith("p-1", "sent");
    });

    describe("claim fingerprint", () => {
        const expectedFingerprint = (extra: Record<string, unknown>) => createHash("sha256")
            .update(JSON.stringify({
                documentId: "doc-1",
                prefillEndDate: null,
                ...extra,
                templateId: "template-1",
                generation: "2026-10-01T00:00:00.000Z",
            }))
            .digest("hex");

        async function claimedFingerprint(prefillAmounts?: Record<string, unknown>) {
            const { usecase, dispatchBoundary } = build({
                workflowStates: [STEP_070, ...Array.from({ length: 6 }, () => ({ ...STEP_070, statusCode: "040" }))],
            });
            jest.useFakeTimers();
            const result = usecase.execute({
                documentId: "doc-1",
                branchId: "branch-1",
                progressId: "p-1",
                ...(prefillAmounts ? { prefillAmounts: prefillAmounts as never } : {}),
            }, TEST_PRINCIPAL);
            await jest.runAllTimersAsync();
            await result;
            return (dispatchBoundary.claim.mock.calls[0]![0] as { fingerprint: string }).fingerprint;
        }

        it("is unchanged when no amounts are passed", async () => {
            expect(await claimedFingerprint()).toBe(expectedFingerprint({}));
        });

        it("includes the amounts when they are passed", async () => {
            const prefillAmounts = { fullPrice: 1000, grant: 500, actualPrice: 500 };
            const fingerprint = await claimedFingerprint(prefillAmounts);
            expect(fingerprint).toBe(expectedFingerprint({ prefillAmounts }));
            expect(fingerprint).not.toBe(expectedFingerprint({}));
        });
    });

    it("applies the same classification when only the status code can be read", async () => {
        const { usecase, dispatchBoundary } = build({
            statusCodes: Array.from({ length: 6 }, () => "040"),
        });

        const result = await run(usecase);

        expect(result).toEqual(expect.objectContaining({
            ok: false,
            reason: "eformsign_revoke_requested",
            fallbackHint: "manual_check",
        }));
        expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
    });

    it("still settles a request that the vendor completes (042) as a terminal failure", async () => {
        const { usecase } = build({
            workflowStates: [
                STEP_070,
                { ...STEP_070, statusCode: "040" },
                { ...STEP_070, statusCode: "042" },
            ],
        });

        await expect(run(usecase)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "eformsign_terminal_failure",
            code: "EFORMSIGN_TERMINAL_FAILURE",
        }));
    });

    it("still reports a genuine advancement as advanced and records it", async () => {
        const { usecase, dispatchBoundary } = build({
            workflowStates: [
                { statusCode: "060", stepType: "05", stepIndex: "3", stepName: "제공기관 확인" },
                STEP_070,
            ],
        });

        await expect(run(usecase)).resolves.toEqual({ ok: true, completed: false, durationMs: 31_000 });
        expect(dispatchBoundary.markAccepted).toHaveBeenCalledWith(
            expect.anything(),
            "doc-1",
            { outcome: "advanced" },
        );
    });

    // 계약-04: 071 left the terminal set, but a finalize must still refuse to start on it and
    // must settle a running one as failed instead of waiting as pending until the timeout.
    it.each(["071", "doc_reject_reviewer"])(
        "refuses up front when the local row is a reviewer rejection (%s)",
        async (localStatusType) => {
            const { usecase, headlessService, dispatchBoundary } = build({
                workflowStates: [STEP_070],
                localStatusType,
            });

            await expect(run(usecase)).resolves.toEqual(expect.objectContaining({
                ok: false,
                reason: "authorization_denied",
                fallbackHint: "manual_check",
            }));
            expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
            expect(dispatchBoundary.claim).not.toHaveBeenCalled();
        },
    );

    it("settles a send followed by vendor 071 as a terminal failure when only the status code can be read", async () => {
        const { usecase } = build({
            statusCodes: ["071"],
        });

        await expect(run(usecase)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "eformsign_terminal_failure",
            code: "EFORMSIGN_TERMINAL_FAILURE",
        }));
    });

    it("settles a send followed by vendor 071 as a terminal failure when the workflow state can be read", async () => {
        const { usecase } = build({
            workflowStates: [STEP_070, { ...STEP_070, statusCode: "071" }],
        });

        await expect(run(usecase)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "eformsign_terminal_failure",
            code: "EFORMSIGN_TERMINAL_FAILURE",
        }));
    });

    it.each(["040", "doc_request_revoke"])(
        "refuses up front when the local row is already revoke-requested (%s)",
        async (localStatusType) => {
            const { usecase, headlessService, dispatchBoundary } = build({
                workflowStates: [STEP_070],
                localStatusType,
            });

            await expect(run(usecase)).resolves.toEqual(expect.objectContaining({
                ok: false,
                reason: "authorization_denied",
                fallbackHint: "manual_check",
            }));
            expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
            expect(dispatchBoundary.claim).not.toHaveBeenCalled();
        },
    );
});

describe("FinalizeDocumentHeadlessUsecase nightly provider-step check", () => {
    const PROVIDER_REVIEW = { statusCode: "070", stepType: "06", stepIndex: "4", stepName: "검토자 1" };
    const PROVIDER_CONFIRM = { statusCode: "060", stepType: "05", stepIndex: "3", stepName: "제공기관 확인" };
    const PROVIDER_ACCEPTED = { ...PROVIDER_CONFIRM, statusCode: "062" };
    const PROVIDER_OPENED = { ...PROVIDER_CONFIRM, statusCode: "064" };
    const CUSTOMER_STEP = { statusCode: "060", stepType: "05", stepIndex: "2", stepName: "이용자" };
    const INTENT = { id: "intent-1", branchId: "branch-1" };

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    function build(fetchDocumentWorkflowState?: jest.Mock, isLeaseHeld?: () => boolean) {
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn().mockResolvedValue({ mode: { type: "02" } }),
            ...(fetchDocumentWorkflowState ? { fetchDocumentWorkflowState } : {}),
        };
        const headlessService = {
            dispatchFinalize: jest.fn().mockResolvedValue({
                ok: false,
                reason: "editor unavailable",
                durationMs: 1,
            }),
        };
        const dispatchBoundary = {
            claim: jest.fn().mockResolvedValue({ disposition: "claimed", intent: INTENT }),
            releaseBeforeSend: jest.fn().mockResolvedValue(null),
            markAccepted: jest.fn().mockResolvedValue(null),
            markUncertain: jest.fn().mockResolvedValue(null),
        };
        const repository = {
            findByDocumentId: jest.fn().mockResolvedValue({
                id: 42,
                documentId: "doc-1",
                documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                clientId: 7,
                employeeScheduleId: null,
                templateId: "template-1",
                statusType: "070",
                expired: false,
                updatedDate: new Date("2026-10-01T00:00:00.000Z"),
            }),
        };
        const assignmentGuard = { assertAssignedClient: jest.fn().mockResolvedValue({ scheduleId: 1 }) };
        const progressService = { emit: jest.fn() };
        const operationLock = isLeaseHeld ? {
            runExclusive: jest.fn(async (
                _key: unknown,
                work: (lease: { isHeld: () => boolean }) => unknown,
            ) => work({ isHeld: isLeaseHeld })),
        } : undefined;
        const usecase = new FinalizeDocumentHeadlessUsecase(
            eformsignService as never,
            headlessService as never,
            createCredentialBoundary() as never,
            progressService as never,
            operationLock as never,
            undefined,
            repository as never,
            assignmentGuard as never,
            dispatchBoundary as never,
        );
        return { usecase, eformsignService, headlessService, dispatchBoundary, progressService };
    }

    function run(
        usecase: FinalizeDocumentHeadlessUsecase,
        options: { requireProviderStep?: boolean } = { requireProviderStep: true },
    ) {
        return usecase.execute({ documentId: "doc-1", branchId: "branch-1", ...options }, TEST_PRINCIPAL);
    }

    async function runAfterSend(
        initial: EformsignDocumentWorkflowState,
        postSendReads: [EformsignDocumentWorkflowState, ...EformsignDocumentWorkflowState[]],
        options?: { requireProviderStep?: boolean },
    ) {
        jest.useFakeTimers();
        const fetchDocumentWorkflowState = jest.fn().mockResolvedValue(initial);
        const { usecase, headlessService, dispatchBoundary } = build(fetchDocumentWorkflowState);
        headlessService.dispatchFinalize.mockImplementation(async ({ onProgress }) => {
            await onProgress("creating");
            await onProgress("sent");
            for (const state of postSendReads) {
                fetchDocumentWorkflowState.mockResolvedValueOnce(state);
            }
            fetchDocumentWorkflowState.mockResolvedValue(postSendReads[postSendReads.length - 1]);
            return { ok: true, durationMs: 1 };
        });

        const result = run(usecase, options);
        await jest.runAllTimersAsync();
        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
        return { result: await result, dispatchBoundary, fetchDocumentWorkflowState };
    }

    async function expectRefusal(context: ReturnType<typeof build>) {
        await expect(run(context.usecase)).resolves.toMatchObject({
            ok: false,
            reason: "not_provider_step",
            fallbackHint: "iframe",
            code: "DOCUMENT_FINALIZE_FAILED",
            outcome: "NOT_APPLIED",
        });
        expect(context.eformsignService.generateStaffCompletionOptions).not.toHaveBeenCalled();
        expect(context.headlessService.dispatchFinalize).not.toHaveBeenCalled();
        expect(context.dispatchBoundary.releaseBeforeSend).toHaveBeenCalledTimes(1);
        expect(context.dispatchBoundary.releaseBeforeSend).toHaveBeenCalledWith(INTENT, "not_provider_step");
        expect(context.progressService.emit).not.toHaveBeenCalled();
    }

    it("refuses a live customer signature and logs only the document id and status", async () => {
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const context = build(jest.fn().mockResolvedValue(CUSTOMER_STEP));

        await expectRefusal(context);

        const messages = warn.mock.calls.map(([message]) => String(message));
        expect(messages.filter((message) => message.includes("doc-1") && message.includes("060"))).toHaveLength(1);
        expect(messages).not.toContainEqual(expect.stringContaining("이용자"));
    });

    it.each([
        ["a named provider confirmation at 060", { statusCode: "060", stepType: "05", stepIndex: "3", stepName: "제공기관 확인" }],
        ["an unnamed review at 070", { statusCode: "070", stepType: "06", stepIndex: "3" }],
    ])("dispatches for %s", async (_label, state) => {
        const { usecase, headlessService } = build(jest.fn().mockResolvedValue(state));

        await run(usecase);

        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["a customer signature with step type 06", { ...CUSTOMER_STEP, stepType: "06" }],
        ["a signature with no step name", { statusCode: "060", stepType: "05", stepIndex: "3" }],
        ["an in-between review status", { statusCode: "072", stepType: "06", stepIndex: "3", stepName: "제공기관 검토" }],
    ])("refuses %s", async (_label, state) => {
        await expectRefusal(build(jest.fn().mockResolvedValue(state)));
    });

    it("refuses when the workflow read fails and logs that the status is unreadable", async () => {
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const context = build(jest.fn().mockRejectedValue(new Error("workflow read failed")));

        await expectRefusal(context);

        const messages = warn.mock.calls.map(([message]) => String(message));
        expect(messages.filter((message) => message.includes("doc-1") && message.includes("unreadable"))).toHaveLength(1);
    });

    it("refuses when the workflow reader is unavailable", async () => {
        await expectRefusal(build());
    });

    it("refuses a named provider confirmation without a status code on the first read", async () => {
        await expectRefusal(build(jest.fn().mockResolvedValue({
            stepType: "05",
            stepIndex: "3",
            stepName: "제공기관 확인",
        })));
    });

    it.each([
        { scenario: "shows the customer signature", read: async () => CUSTOMER_STEP, status: "060" },
        {
            scenario: "fails",
            read: async () => { throw new Error("workflow read failed"); },
            status: "unreadable",
        },
        { scenario: "returns no workflow fields", read: async () => ({}), status: "unreadable" },
    ])("refuses before dispatch when the second live read $scenario", async ({ read, status }) => {
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const fetchDocumentWorkflowState = jest.fn()
            .mockResolvedValueOnce(PROVIDER_REVIEW)
            .mockImplementationOnce(read);
        const { usecase, eformsignService, headlessService, dispatchBoundary, progressService } =
            build(fetchDocumentWorkflowState);

        await expect(run(usecase)).resolves.toMatchObject({
            ok: false,
            reason: "not_provider_step",
            fallbackHint: "iframe",
            code: "DOCUMENT_FINALIZE_FAILED",
            outcome: "NOT_APPLIED",
        });
        expect(eformsignService.generateStaffCompletionOptions).toHaveBeenCalledTimes(1);
        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
        expect(dispatchBoundary.releaseBeforeSend).toHaveBeenCalledTimes(1);
        expect(dispatchBoundary.releaseBeforeSend).toHaveBeenCalledWith(INTENT, "not_provider_step");
        expect(progressService.emit).not.toHaveBeenCalled();
        expect(fetchDocumentWorkflowState).toHaveBeenCalledTimes(2);
        expect(warn.mock.calls.filter(([message]) => String(message).startsWith("Nightly contract finalize refused")))
            .toEqual([[`Nightly contract finalize refused for doc-1 (eformsign status: ${status}).`]]);
    });

    it("dispatches for a provider step re-read after building the editor options", async () => {
        const fetchDocumentWorkflowState = jest.fn()
            .mockResolvedValueOnce(PROVIDER_REVIEW)
            .mockResolvedValueOnce(PROVIDER_CONFIRM);
        const { usecase, eformsignService, headlessService } = build(fetchDocumentWorkflowState);

        await run(usecase);

        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
        const [optionsOrder] = eformsignService.generateStaffCompletionOptions.mock.invocationCallOrder;
        const secondReadOrder = fetchDocumentWorkflowState.mock.invocationCallOrder[1];
        const [dispatchOrder] = headlessService.dispatchFinalize.mock.invocationCallOrder;
        if (optionsOrder === undefined || secondReadOrder === undefined || dispatchOrder === undefined) {
            throw new Error("Expected the editor options, second live read, and dispatch to be called");
        }
        expect(secondReadOrder).toBeGreaterThan(optionsOrder);
        expect(secondReadOrder).toBeLessThan(dispatchOrder);
    });

    it("refuses when the operation lease is lost during the second live read", async () => {
        let held = true;
        const fetchDocumentWorkflowState = jest.fn()
            .mockResolvedValueOnce(PROVIDER_REVIEW)
            .mockImplementationOnce(async () => {
                await Promise.resolve();
                held = false;
                return PROVIDER_CONFIRM;
            });
        const { usecase, headlessService } = build(fetchDocumentWorkflowState, () => held);

        await expect(run(usecase)).resolves.toMatchObject({ ok: false, reason: "operation_lock_lost" });
        expect(fetchDocumentWorkflowState).toHaveBeenCalledTimes(2);
        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
    });

    it("requires a manual check when the workflow advances only before dispatch", async () => {
        jest.useFakeTimers();
        const fetchDocumentWorkflowState = jest.fn()
            .mockResolvedValueOnce(PROVIDER_CONFIRM)
            .mockResolvedValue(PROVIDER_REVIEW);
        const { usecase, headlessService, dispatchBoundary } = build(fetchDocumentWorkflowState);
        headlessService.dispatchFinalize.mockImplementation(async ({ onProgress }) => {
            await onProgress("creating");
            await onProgress("sent");
            return { ok: true, durationMs: 1 };
        });

        const result = run(usecase);
        await jest.runAllTimersAsync();

        await expect(result).resolves.toMatchObject({ ok: false, fallbackHint: "manual_check" });
        expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
        expect(dispatchBoundary.markUncertain).toHaveBeenCalledWith(INTENT, expect.any(String), "doc-1");
    });

    it("waits through 062 for the nightly provider confirmation to advance to review", async () => {
        const { result, dispatchBoundary } = await runAfterSend(PROVIDER_CONFIRM, [
            PROVIDER_ACCEPTED,
            PROVIDER_REVIEW,
        ]);

        expect(result).toMatchObject({ ok: true, completed: false });
        expect(dispatchBoundary.markAccepted).toHaveBeenCalledWith(INTENT, "doc-1", { outcome: "advanced" });
    });

    it("waits through 062 for the nightly provider confirmation to reach completion at 003", async () => {
        const { result, fetchDocumentWorkflowState } = await runAfterSend(PROVIDER_CONFIRM, [
            PROVIDER_ACCEPTED,
            { statusCode: "003" },
        ]);

        expect(fetchDocumentWorkflowState).toHaveBeenCalledTimes(4);
        expect(result).toMatchObject({ ok: true, completed: true });
    });

    it("fails the nightly provider confirmation at 061 even when the workflow step changes", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [{ ...PROVIDER_REVIEW, statusCode: "061" }]);

        expect(result).toMatchObject({ ok: false, code: "EFORMSIGN_TERMINAL_FAILURE" });
    });

    it("fails the nightly provider confirmation at 080 when the workflow step stays the same", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [{ ...PROVIDER_CONFIRM, statusCode: "080" }]);

        expect(result).toMatchObject({ ok: false, code: "EFORMSIGN_TERMINAL_FAILURE" });
    });

    it.each([PROVIDER_ACCEPTED, PROVIDER_OPENED])(
        "requires a manual check when the nightly provider confirmation stays at $statusCode",
        async (current) => {
            const { result, dispatchBoundary } = await runAfterSend(PROVIDER_CONFIRM, [current]);

            expect(result).toMatchObject({
                ok: false,
                fallbackHint: "manual_check",
                code: "DOCUMENT_FINALIZE_UNCONFIRMED",
            });
            expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
            expect(dispatchBoundary.markUncertain).toHaveBeenCalledWith(INTENT, expect.any(String), "doc-1");
        },
    );

    it.each([
        { before: "05", after: "5" },
        { before: "5", after: "05" },
    ])(
        "requires a manual check when nightly step type $before is read as $after at 064",
        async ({ before, after }) => {
            const { result, dispatchBoundary } = await runAfterSend(
                { ...PROVIDER_CONFIRM, stepType: before },
                [{ ...PROVIDER_OPENED, stepType: after }],
            );

            expect(result).toMatchObject({
                ok: false,
                fallbackHint: "manual_check",
                code: "DOCUMENT_FINALIZE_UNCONFIRMED",
            });
            expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
            expect(dispatchBoundary.markUncertain).toHaveBeenCalledWith(INTENT, expect.any(String), "doc-1");
        },
    );

    const REVIEW_TEMP_SAVE = { ...PROVIDER_REVIEW, statusCode: "001" };

    it("dispatches for a reviewer-step temp save (001/06), like 070", async () => {
        const { usecase, headlessService } = build(jest.fn().mockResolvedValue(REVIEW_TEMP_SAVE));

        await run(usecase);

        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
    });

    it.each(["00", "05"])("refuses a temp save at step type %s", async (stepType) => {
        await expectRefusal(build(jest.fn().mockResolvedValue({ ...REVIEW_TEMP_SAVE, stepType })));
    });

    it.each([
        ["070 becoming a temp save", PROVIDER_REVIEW, REVIEW_TEMP_SAVE],
        ["a temp save becoming 070", REVIEW_TEMP_SAVE, PROVIDER_REVIEW],
    ])("does not read %s at the same step as progress", async (_label, before, after) => {
        const { result, dispatchBoundary } = await runAfterSend(before, [after], {});

        expect(result).toMatchObject({ ok: false, code: "DOCUMENT_FINALIZE_UNCONFIRMED" });
        expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
    });

    it("detects a nightly step type change to 6 without a leading zero", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [
            { ...PROVIDER_CONFIRM, statusCode: "070", stepType: "6" },
        ]);

        expect(result).toMatchObject({ ok: true, completed: false });
    });

    it("completes the nightly provider review at 072", async () => {
        const { result } = await runAfterSend(PROVIDER_REVIEW, [{ ...PROVIDER_REVIEW, statusCode: "072" }]);

        expect(result).toMatchObject({ ok: true, completed: true });
    });

    it("preserves completion at 062 when requireProviderStep is omitted", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [PROVIDER_ACCEPTED], {});

        expect(result).toMatchObject({ ok: true, completed: true });
    });

    it("preserves status-only advancement at 064 when requireProviderStep is omitted", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [PROVIDER_OPENED], {});

        expect(result).toMatchObject({ ok: true, completed: false });
    });

    it("preserves the existing raw step type comparison for runs that are not nightly", async () => {
        const { result } = await runAfterSend(PROVIDER_CONFIRM, [
            { ...PROVIDER_CONFIRM, stepType: "5" },
        ], {});

        expect(result).toMatchObject({ ok: true, completed: false });
    });

    it("reads the workflow only once before dispatch when requireProviderStep is omitted", async () => {
        const fetchDocumentWorkflowState = jest.fn().mockResolvedValue(CUSTOMER_STEP);
        const { usecase, headlessService } = build(fetchDocumentWorkflowState);
        let readsAtDispatch: number | undefined;
        headlessService.dispatchFinalize.mockImplementation(async () => {
            readsAtDispatch = fetchDocumentWorkflowState.mock.calls.length;
            return { ok: false, reason: "editor unavailable", durationMs: 1 };
        });

        await run(usecase, {});

        expect(readsAtDispatch).toBe(1);
    });

    it.each([
        ["omitted", {}],
        ["false", { requireProviderStep: false }],
    ])("dispatches for a customer signature when requireProviderStep is %s", async (_label, options) => {
        const { usecase, headlessService } = build(jest.fn().mockResolvedValue(CUSTOMER_STEP));

        await run(usecase, options);

        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
    });
});

describe("FinalizeDocumentHeadlessUsecase end date before the contract start", () => {
    const INTENT = { id: "intent-1", branchId: "branch-1" };
    const REASON = "end_date_before_contract_start";

    afterEach(() => {
        jest.restoreAllMocks();
    });

    function build(operationLock?: EformsignOperationLockService) {
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn().mockRejectedValue(staffCompletionEndBeforeStartException()),
            fetchDocumentWorkflowState: jest.fn().mockResolvedValue({ statusCode: "070" }),
        };
        const headlessService = { dispatchFinalize: jest.fn() };
        const dispatchBoundary = {
            claim: jest.fn().mockResolvedValue({ disposition: "claimed", intent: INTENT }),
            releaseBeforeSend: jest.fn().mockResolvedValue(null),
            markAccepted: jest.fn().mockResolvedValue(null),
            markUncertain: jest.fn().mockResolvedValue(null),
        };
        const repository = {
            findByDocumentId: jest.fn().mockResolvedValue({
                id: 42,
                documentId: "doc-1",
                documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                clientId: 7,
                employeeScheduleId: null,
                templateId: "template-1",
                statusType: "070",
                expired: false,
                updatedDate: new Date("2026-10-01T00:00:00.000Z"),
            }),
        };
        const progressService = { emit: jest.fn() };
        const usecase = new FinalizeDocumentHeadlessUsecase(
            eformsignService as never,
            headlessService as never,
            createCredentialBoundary() as never,
            progressService as never,
            operationLock,
            undefined,
            repository as never,
            { assertAssignedClient: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
            dispatchBoundary as never,
        );
        return { usecase, headlessService, dispatchBoundary, progressService };
    }

    // A 문서 수정 takes the same lock and can change the start date this check reads.
    it("waits behind a 문서 수정, is refused once it runs, and leaves the lock free for another edit", async () => {
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const lock = new EformsignOperationLockService(null);
        const { usecase, dispatchBoundary } = build(lock);
        let release: () => void = () => undefined;
        const editing = lock.runExclusive(
            "finalize:doc-1",
            () => new Promise<void>((resolve) => { release = resolve; }),
            EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER,
        );
        const finalize = () => usecase.execute(
            { documentId: "doc-1", branchId: "branch-1", prefillEndDate: "2026-12-04" },
            TEST_PRINCIPAL,
        );

        await expect(finalize()).resolves.toMatchObject({ reason: "operation_in_progress", heldByReviewEdit: true });
        expect(dispatchBoundary.claim).not.toHaveBeenCalled();

        release();
        await editing;

        await expect(finalize()).resolves.toMatchObject({ reason: REASON, outcome: "NOT_APPLIED" });
        await expect(lock.runExclusive("finalize:doc-1", async () => "edit", EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER))
            .resolves.toBe("edit");
    });

    it.each([
        ["a staff finalize", {}],
        ["the nightly job", { requireProviderStep: true }],
    ])("ends %s in a registered pre-send failure with the dispatch intent released", async (_label, options) => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const { usecase, headlessService, dispatchBoundary, progressService } = build();

        await expect(usecase.execute({
            documentId: "doc-1",
            branchId: "branch-1",
            prefillEndDate: "2026-12-04",
            progressId: "progress-1",
            ...options,
        }, TEST_PRINCIPAL)).resolves.toEqual({
            ok: false,
            reason: REASON,
            // Nothing was sent: the nightly worker must read this as a pre-send
            // failure, never as an ambiguous send that needs reconciliation.
            fallbackHint: "iframe",
            dispatchIntentId: "intent-1",
            durationMs: expect.any(Number),
            code: "CONTRACT_END_DATE_BEFORE_START",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        });

        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
        expect(dispatchBoundary.releaseBeforeSend).toHaveBeenCalledTimes(1);
        expect(dispatchBoundary.releaseBeforeSend).toHaveBeenCalledWith(INTENT, REASON);
        expect(dispatchBoundary.markUncertain).not.toHaveBeenCalled();
        expect(dispatchBoundary.markAccepted).not.toHaveBeenCalled();
        expect(progressService.emit).toHaveBeenCalledWith("progress-1", "failed", REASON, undefined);
    });

    it("still reports any other options failure with its sanitized message", async () => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const { usecase, dispatchBoundary } = build();
        (usecase as any).eformsignService.generateStaffCompletionOptions.mockRejectedValue(new Error("vendor exploded"));

        await expect(usecase.execute({
            documentId: "doc-1", branchId: "branch-1", prefillEndDate: "2026-12-04",
        }, TEST_PRINCIPAL)).resolves.toMatchObject({
            ok: false,
            reason: "vendor exploded",
            code: "DOCUMENT_FINALIZE_FAILED",
        });
        expect(dispatchBoundary.releaseBeforeSend).toHaveBeenCalledWith(INTENT, "vendor exploded");
    });
});
