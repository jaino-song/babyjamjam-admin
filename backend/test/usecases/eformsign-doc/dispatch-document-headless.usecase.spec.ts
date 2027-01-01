import { ConflictException } from "@nestjs/common";
import { DispatchDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/dispatch-document-headless.usecase";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { EformsignOperationAlreadyRunningError, EformsignOperationLockUnavailableError } from "infrastructure/locking/eformsign-operation-lock.service";

const RECOVERY_NONE = { action: "NONE", retry: { mode: "NEVER" } } as const;
const RECOVERY_CHECK_STATUS = { action: "CHECK_STATUS", retry: { mode: "NEVER" } } as const;

const TEST_PRINCIPAL = {
    userId: "test-user",
    branchId: "branch-1",
    globalRole: "owner",
    branchRole: "owner",
} as const;

const CUSTOMER_PHONE = "010-2222-3333";
const CLIENT_FALLBACK_PHONE = "010-6666-7777";

const TEMPLATE_WORKFLOW_CONFIG = {
    form_id: "template-1",
    config: {
        step_settings: [
            { seq: 1, type: "write", step_group: 1, option: {} },
            { seq: 2, type: "participant", step_group: 2, option: {} },
            { seq: 3, type: "participant", step_group: 3, option: {} },
            { seq: 4, type: "complete", step_group: 4, option: {} },
        ],
    },
};

function createWorkflowClient(workflowConfig: unknown = TEMPLATE_WORKFLOW_CONFIG, workflowError?: unknown) {
    const getTemplateWorkflowConfig = jest.fn();
    if (workflowError !== undefined) {
        getTemplateWorkflowConfig.mockRejectedValue(workflowError);
    } else {
        getTemplateWorkflowConfig.mockResolvedValue(workflowConfig);
    }
    return { getTemplateWorkflowConfig };
}

function resolveEffectiveTemplateId(templateId?: string | null): string {
    return templateId?.trim() || "template-1";
}

function createCredentialBoundary() {
    return {
        withCredentials: jest.fn(async (
            _principal: unknown,
            _capability: unknown,
            operation: (credentials: { accessToken: string; refreshToken: string }) => unknown,
        ) => operation({ accessToken: "access-token", refreshToken: "refresh-token" })),
    };
}

// Historical business cases model the explicit no-authority contract boundary.
// Connected authority/lease behavior is exercised with the real adapter in the runtime specs.
function legacyUsecase(...args: ConstructorParameters<typeof DispatchDocumentHeadlessUsecase>) {
    const boundary: any = args[13] ?? { claim: jest.fn().mockResolvedValue({ disposition: "claimed", intent: { id: "fixture-intent", attemptCount: 1 } }),
        markAccepted: jest.fn().mockResolvedValue(null), markUncertain: jest.fn().mockResolvedValue(null), releaseBeforeSend: jest.fn().mockResolvedValue(null) };
    args[13] = { ...boundary, claimContract: boundary.claim };
    return new DispatchDocumentHeadlessUsecase(...args);
}

describe("DispatchDocumentHeadlessUsecase", () => {
    it.each(["idle", "stale CAS", "possible submit", "callback"] as const)(
        "keeps worker creation fail-closed unless the idle outcome is persisted (%s)", async scenario => {
            const worker = { jobId: "job", leaseToken: "lease", contractGeneration: "generation" };
            const intent = { id: "intent", attemptCount: 1, branchId: "branch-1" };
            const release = jest.fn().mockResolvedValue(undefined);
            if (scenario === "stale CAS") release.mockRejectedValue(new Error("RECOVERY_STALE"));
            const boundary = {
                claim: jest.fn().mockResolvedValue({ intent, disposition: "claimed" }),
                releaseIdleContractCreation: release,
                markUncertain: jest.fn().mockResolvedValue(null),
                releaseBeforeSend: jest.fn(),
            };
            const dispatchCreation = jest.fn(async ({ onProgress }) => {
                await onProgress("client-started");
                if (scenario === "possible submit") await onProgress("creating");
                return { ok: false, durationMs: 10, reason: "headless creation dispatch failed (timeout)",
                    ...(scenario === "idle" || scenario === "stale CAS" ? { noSendProof: "contract_gate_idle_before_click" } : {}) };
            });
            const usecase = legacyUsecase(
                { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
                { dispatchCreation } as never,
                { findByArea: jest.fn() } as never,
                createCredentialBoundary() as never,
                { execute: jest.fn() } as never,
                { execute: jest.fn() } as never,
                { emit: jest.fn() } as never,
                { findById: jest.fn() } as never,
                { assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
                { findByClientId: jest.fn().mockResolvedValue([]) } as never,
                { execute: jest.fn() } as never,
                createWorkflowClient() as never,
                undefined,
                boundary as never,
            );
            const result = await usecase.execute("branch-1", { clientId: 7, contractData: {
                customerContact: CUSTOMER_PHONE, caretaker1Contact: "010-1111-2222",
            } as never }, { branchId: "branch-1", source: "worker" }, worker);
            expect(dispatchCreation).toHaveBeenCalledTimes(1);
            expect(boundary.releaseBeforeSend).not.toHaveBeenCalled();
            if (scenario === "idle" || scenario === "stale CAS") expect(release).toHaveBeenCalledWith(worker, intent);
            else expect(release).not.toHaveBeenCalled();
            if (scenario === "idle") {
                expect(result).toMatchObject({ ok: false, idleCreationReleased: true });
                expect(boundary.markUncertain).not.toHaveBeenCalled();
            } else {
                expect(result).not.toHaveProperty("idleCreationReleased");
                expect(boundary.markUncertain).toHaveBeenCalledWith(intent, "contract_creation_unverified", ...(scenario === "stale CAS" ? [] : [undefined]));
            }
        },
    );

    it("rejects a malformed customer contact before assignment or headless provider work", async () => {
        const assignmentGuard = { assertLiveAssignedProvider: jest.fn() };
        const headless = { dispatchCreation: jest.fn() };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headless as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            assignmentGuard as never,
            { findByClientId: jest.fn() } as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: {
                customerContact: "not-a-phone",
                caretaker1Contact: "010-1111-2222",
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "invalid_customer_phone",
            code: "INVALID_CUSTOMER_PHONE",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));

        expect(assignmentGuard.assertLiveAssignedProvider).not.toHaveBeenCalled();
        expect(headless.dispatchCreation).not.toHaveBeenCalled();
    });

    it.each(["caretaker1Contact", "issuerPhone"])("rejects malformed %s before assignment or headless provider work", async (field) => {
        const assignmentGuard = { assertLiveAssignedProvider: jest.fn() };
        const headless = { dispatchCreation: jest.fn() };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headless as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            assignmentGuard as never,
            { findByClientId: jest.fn() } as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: {
                customerContact: "010-1111-2222",
                caretaker1Contact: "010-3333-4444",
                [field]: "not-a-phone",
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "invalid_provider_phone",
            code: "INVALID_PROVIDER_PHONE",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));

        expect(assignmentGuard.assertLiveAssignedProvider).not.toHaveBeenCalled();
        expect(headless.dispatchCreation).not.toHaveBeenCalled();
    });

    it("persists the current eformsign status after headless creation", async () => {
        const eformsignService = {
            resolveEffectiveTemplateId,
            generateDispatchOptions: jest.fn().mockReturnValue({
                mode: { type: "01" },
                prefill: { document_name: "산모신생아건강관리서비스 계약서" },
            }),
        };
        const headlessService = {
            dispatchCreation: jest.fn().mockResolvedValue({
                ok: true,
                documentId: "doc-1",
                durationMs: 1200,
            }),
        };
        const areaTemplateService = {
            findByArea: jest.fn().mockResolvedValue(null),
        };
        const getAccessTokenUsecase = {
            execute: jest.fn().mockResolvedValue({
                oauth_token: {
                    access_token: "access-token",
                    refresh_token: "refresh-token",
                },
            }),
        };
        const createEformsignDocUsecase = {
            execute: jest.fn().mockResolvedValue(undefined),
        };
        const fetchEformsignDocFromApiUsecase = {
            execute: jest.fn().mockResolvedValue({
                template: {
                    id: "template-1",
                    name: "서구 계약서 (검토 단계)",
                },
                current_status: {
                    status_type: "003",
                    step_type: "01",
                    step_index: "4",
                    step_name: "완료",
                    expired_date: 0,
                    _expired: false,
                },
            }),
        };
        const progressService = {
            emit: jest.fn(),
        };
        const clientRepository = {
            findById: jest.fn().mockResolvedValue({
                name: "김고객",
                phone: CLIENT_FALLBACK_PHONE,
            }),
        };
        const assignmentGuard = {
            assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 10 }),
        };

        const usecase = legacyUsecase(
            eformsignService as never,
            headlessService as never,
            areaTemplateService as never,
            createCredentialBoundary() as never,
            createEformsignDocUsecase as never,
            fetchEformsignDocFromApiUsecase as never,
            progressService as never,
            clientRepository as never,
            assignmentGuard as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            progressId: "progress-1",
            contractData: {
                customerName: "김고객",
                customerContact: CUSTOMER_PHONE,
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual({
            ok: true,
            documentId: "doc-1",
            durationMs: 1200,
        });

        expect(createEformsignDocUsecase.execute).toHaveBeenCalledWith(
            "branch-1",
            expect.objectContaining({
                documentId: "doc-1",
                documentName: "산모신생아건강관리서비스 계약서",
                clientId: 7,
                statusType: "003",
                statusDetail: "완료",
                stepType: "01",
                stepIndex: "4",
                stepName: "완료",
                templateName: "서구 계약서 (검토 단계)",
                customerName: "김고객",
                stepRecipientSms: CUSTOMER_PHONE,
            }),
        );
    });

    it("falls back to the initial sign-request status when eformsign status fetch fails", async () => {
        const eformsignService = {
            resolveEffectiveTemplateId,
            generateDispatchOptions: jest.fn().mockReturnValue({ mode: { type: "01" } }),
        };
        const headlessService = {
            dispatchCreation: jest.fn().mockResolvedValue({
                ok: true,
                documentId: "doc-2",
                durationMs: 900,
            }),
        };
        const areaTemplateService = {
            findByArea: jest.fn().mockResolvedValue(null),
        };
        const getAccessTokenUsecase = {
            execute: jest.fn().mockResolvedValue({
                oauth_token: {
                    access_token: "access-token",
                    refresh_token: "refresh-token",
                },
            }),
        };
        const createEformsignDocUsecase = {
            execute: jest.fn().mockResolvedValue(undefined),
        };
        const fetchEformsignDocFromApiUsecase = {
            execute: jest.fn().mockRejectedValue(new Error("document not found")),
        };
        const progressService = {
            emit: jest.fn(),
        };
        const clientRepository = {
            findById: jest.fn().mockResolvedValue(null),
        };
        const assignmentGuard = {
            assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 11 }),
        };

        const usecase = legacyUsecase(
            eformsignService as never,
            headlessService as never,
            areaTemplateService as never,
            createCredentialBoundary() as never,
            createEformsignDocUsecase as never,
            fetchEformsignDocFromApiUsecase as never,
            progressService as never,
            clientRepository as never,
            assignmentGuard as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 8,
            contractData: {
                customerName: "이고객",
                customerContact: "010-0000-0000",
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual({
            ok: true,
            documentId: "doc-2",
            durationMs: 900,
        });

        expect(createEformsignDocUsecase.execute).toHaveBeenCalledWith(
            "branch-1",
            expect.objectContaining({
                documentId: "doc-2",
                documentName: null,
                clientId: 8,
                statusType: "060",
                statusDetail: "서명 요청됨",
                stepType: "01",
                stepIndex: "1",
                stepName: "서명 요청",
            }),
        );
    });

    it("surfaces a registered guard problem code as the dispatch reason", async () => {
        const getAccessTokenUsecase = { execute: jest.fn() };
        const headlessService = { dispatchCreation: jest.fn() };
        const progressService = { emit: jest.fn() };
        const assignmentGuard = {
            assertLiveAssignedProvider: jest.fn().mockRejectedValue(
                new ConflictException(codeOnlyProblemBody("CLIENT_ASSIGNMENT_REQUIRED")),
            ),
        };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headlessService as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            progressService as never,
            { findById: jest.fn() } as never,
            assignmentGuard as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 55,
            progressId: "progress-guard",
            contractData: {
                caretaker1Contact: "010-1111-2222",
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "CLIENT_ASSIGNMENT_REQUIRED",
            fallbackHint: "iframe",
            code: "CLIENT_ASSIGNMENT_REQUIRED",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));

        expect(assignmentGuard.assertLiveAssignedProvider).toHaveBeenCalledWith(
            "branch-1",
            55,
            "010-1111-2222",
        );
        expect(getAccessTokenUsecase.execute).not.toHaveBeenCalled();
        expect(headlessService.dispatchCreation).not.toHaveBeenCalled();
        expect(progressService.emit).toHaveBeenCalledWith(
            "progress-guard",
            "failed",
            "CLIENT_ASSIGNMENT_REQUIRED",
            undefined,
        );
    });

    it("keeps the sanitized message as the reason for errors without a registered problem code", async () => {
        const progressService = { emit: jest.fn() };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn() } as never,
            { dispatchCreation: jest.fn() } as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            progressService as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn().mockRejectedValue(new Error("db connection lost")) } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 55,
            progressId: "progress-fallback",
            contractData: {
                caretaker1Contact: "010-1111-2222",
            } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "db connection lost",
            code: "DOCUMENT_DISPATCH_FAILED",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));

        expect(progressService.emit).toHaveBeenCalledWith(
            "progress-fallback",
            "failed",
            "db connection lost",
            undefined,
        );
    });

    it("returns the remote document id when local persistence fails", async () => {
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
            { dispatchCreation: jest.fn().mockResolvedValue({ ok: true, documentId: "remote-1", durationMs: 50 }) } as never,
            { findByArea: jest.fn().mockResolvedValue({ templateId: "template-1" }) } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn().mockRejectedValue(new Error("db down")) } as never,
            { execute: jest.fn().mockRejectedValue(new Error("not found")) } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn().mockResolvedValue(null) } as never,
            { assertLiveAssignedProvider: jest.fn() } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: { area: "seoul", customerName: "고객" } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "local_persist_failed",
            remoteDocumentId: "remote-1",
            fallbackHint: "adopt",
            code: "DOCUMENT_LOCAL_PERSIST_FAILED",
            outcome: "PARTIALLY_APPLIED",
            recovery: RECOVERY_CHECK_STATUS,
        }));
    });

    // A headless failure is only safe to retry in the iframe if the run never got
    // as far as clicking 전송. Past that point eformsign may already hold the
    // document, and reopening the editor sends a second contract.
    describe("post-send failures", () => {
        const buildUsecase = (overrides: {
            dispatchCreation: jest.Mock;
            remoteDocuments?: unknown[];
            fetchAll?: jest.Mock;
            fetchOne?: jest.Mock;
            createDoc?: jest.Mock;
            workflowConfig?: unknown;
            workflowError?: unknown;
            dispatchBoundary?: Record<string, jest.Mock>;
            eformsignService?: Record<string, jest.Mock>;
            workflowClient?: Record<string, jest.Mock>;
            progressService?: Record<string, jest.Mock>;
            areaTemplate?: unknown;
        }) => legacyUsecase(
            (overrides.eformsignService ?? {
                generateDispatchOptions: jest.fn().mockReturnValue({}),
                resolveEffectiveTemplateId,
            }) as never,
            { dispatchCreation: overrides.dispatchCreation } as never,
            { findByArea: jest.fn().mockResolvedValue(overrides.areaTemplate ?? null) } as never,
            createCredentialBoundary() as never,
            { execute: overrides.createDoc ?? jest.fn().mockResolvedValue(undefined) } as never,
            {
                execute: overrides.fetchOne ?? jest.fn().mockRejectedValue(new Error("not found")),
            } as never,
            (overrides.progressService ?? { emit: jest.fn() }) as never,
            { findById: jest.fn().mockResolvedValue(null) } as never,
            { assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            {
                execute: overrides.fetchAll ?? (
                    overrides.remoteDocuments
                        ? jest.fn().mockResolvedValue(overrides.remoteDocuments)
                        : jest.fn().mockRejectedValue(new Error("remote list unavailable"))
                ),
            } as never,
            (overrides.workflowClient ?? createWorkflowClient(overrides.workflowConfig, overrides.workflowError)) as never,
            undefined,
            overrides.dispatchBoundary as never,
        );

        const params = {
            clientId: 7,
            contractData: { customerName: "김고객", customerContact: "010-0000-0000" } as never,
        };

        it("uses one resolved override for the workflow read and generated mode", async () => {
            const resolve = jest.fn((templateId?: string | null) => templateId?.trim() || "template-1");
            const generate = jest.fn().mockReturnValue({ mode: { type: "01" } });
            const eformsignService = {
                resolveEffectiveTemplateId: resolve,
                generateDispatchOptions: generate,
            };
            const workflowClient = createWorkflowClient({
                form_id: "template-override",
                config: {
                    step_settings: [
                        { seq: 1, type: "write", step_group: 1, option: {} },
                        { seq: 2, type: "participant", step_group: 2, option: {} },
                        { seq: 3, type: "reviewer", step_group: 3, option: {} },
                        { seq: 4, type: "complete", step_group: 4, option: {} },
                    ],
                },
            });
            const usecase = buildUsecase({
                dispatchCreation: jest.fn().mockResolvedValue({ ok: true, documentId: "doc-override", durationMs: 1 }),
                eformsignService,
                workflowClient,
                areaTemplate: { templateId: "template-override" },
            });

            await expect(usecase.execute("branch-1", {
                clientId: 7,
                contractData: {
                    customerName: "김고객",
                    customerContact: "010-0000-0000",
                    area: "seoul",
                } as never,
            }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({ ok: true, documentId: "doc-override" }));

            expect(resolve).toHaveBeenCalledTimes(1);
            expect(resolve).toHaveBeenCalledWith("template-override");
            expect(workflowClient.getTemplateWorkflowConfig).toHaveBeenCalledWith(
                "access-token",
                "template-override",
            );
            expect(generate).toHaveBeenCalledWith(
                expect.any(Object),
                "access-token",
                "refresh-token",
                "template-override",
                expect.objectContaining({ templateId: "template-override" }),
            );
        });

        it.each([
            ["template_workflow_config_invalid", {
                form_id: "template-1",
                config: { step_settings: [{ seq: 1, type: "write", step_group: 1, option: {} }] },
            }],
            ["template_workflow_unsupported", {
                form_id: "template-1",
                config: {
                    step_settings: [
                        { seq: 1, type: "write", step_group: 1, option: {} },
                        { seq: 2, type: "participant", step_group: 2, option: {} },
                        { seq: 3, type: "participant", step_group: 3, option: {} },
                        { seq: 4, type: "participant", step_group: 4, option: {} },
                        { seq: 5, type: "complete", step_group: 5, option: {} },
                    ],
                },
            }],
        ])("returns %s before claiming or dispatching", async (reason, workflowConfig) => {
            const dispatchCreation = jest.fn();
            const claim = jest.fn();
            const boundary = { claim };
            const usecase = buildUsecase({ dispatchCreation, workflowConfig, dispatchBoundary: boundary });

            await expect(usecase.execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    reason,
                    fallbackHint: "manual_check",
                }),
            );
            expect(claim).not.toHaveBeenCalled();
            expect(dispatchCreation).not.toHaveBeenCalled();
        });

        it("returns an unavailable reason without claiming when the workflow read fails", async () => {
            const dispatchCreation = jest.fn();
            const claim = jest.fn();
            const usecase = buildUsecase({
                dispatchCreation,
                workflowError: new Error("provider unavailable"),
                dispatchBoundary: { claim },
            });

            await expect(usecase.execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(
                expect.objectContaining({
                    ok: false,
                    reason: "template_workflow_config_unavailable",
                    fallbackHint: "manual_check",
                }),
            );
            expect(claim).not.toHaveBeenCalled();
            expect(dispatchCreation).not.toHaveBeenCalled();
        });

        it("returns a stable manual-review result for a dispatch claim conflict before generation", async () => {
            const dispatchCreation = jest.fn();
            const generateDispatchOptions = jest.fn();
            const claim = jest.fn().mockRejectedValue(
                new ConflictException("전자문서 작업 요청이 기존 작업과 충돌합니다."),
            );
            const releaseBeforeSend = jest.fn();
            const markAccepted = jest.fn();
            const markUncertain = jest.fn();
            const reconcile = jest.fn();
            const findById = jest.fn();
            const emit = jest.fn();
            const usecase = buildUsecase({
                dispatchCreation,
                dispatchBoundary: {
                    claim,
                    releaseBeforeSend,
                    markAccepted,
                    markUncertain,
                    reconcile,
                    findById,
                },
                eformsignService: {
                    resolveEffectiveTemplateId: jest.fn(resolveEffectiveTemplateId),
                    generateDispatchOptions,
                },
                progressService: { emit },
            });

            const result = await usecase.execute("branch-1", {
                ...params,
                progressId: "progress-1",
            }, TEST_PRINCIPAL);

            expect(result).toEqual(expect.objectContaining({
                ok: false,
                reason: "dispatch_conflict_manual_review_required",
                fallbackHint: "manual_check",
            }));
            expect(claim).toHaveBeenCalledTimes(1);
            expect(generateDispatchOptions).not.toHaveBeenCalled();
            expect(dispatchCreation).not.toHaveBeenCalled();
            expect(releaseBeforeSend).not.toHaveBeenCalled();
            expect(markAccepted).not.toHaveBeenCalled();
            expect(markUncertain).not.toHaveBeenCalled();
            expect(reconcile).not.toHaveBeenCalled();
            expect(findById).not.toHaveBeenCalled();
            expect(emit).toHaveBeenCalledWith(
                "progress-1",
                "failed",
                "dispatch_conflict_manual_review_required",
                undefined,
            );
        });

        it("retains the existing fallback for non-conflict claim errors", async () => {
            const dispatchCreation = jest.fn();
            const generateDispatchOptions = jest.fn();
            const claim = jest.fn().mockRejectedValue(new Error("claim unavailable"));
            const releaseBeforeSend = jest.fn();
            const markAccepted = jest.fn();
            const markUncertain = jest.fn();
            const emit = jest.fn();
            const usecase = buildUsecase({
                dispatchCreation,
                dispatchBoundary: { claim, releaseBeforeSend, markAccepted, markUncertain },
                eformsignService: {
                    resolveEffectiveTemplateId: jest.fn(resolveEffectiveTemplateId),
                    generateDispatchOptions,
                },
                progressService: { emit },
            });

            const result = await usecase.execute("branch-1", {
                ...params,
                progressId: "progress-2",
            }, TEST_PRINCIPAL);

            expect(result).toEqual(expect.objectContaining({
                ok: false,
                reason: "claim unavailable",
                fallbackHint: "iframe",
            }));
            expect(claim).toHaveBeenCalledTimes(1);
            expect(generateDispatchOptions).not.toHaveBeenCalled();
            expect(dispatchCreation).not.toHaveBeenCalled();
            expect(releaseBeforeSend).not.toHaveBeenCalled();
            expect(markAccepted).not.toHaveBeenCalled();
            expect(markUncertain).not.toHaveBeenCalled();
            expect(emit).toHaveBeenCalledWith("progress-2", "failed", "claim unavailable", undefined);
        });

        it("still offers the iframe when the run failed before reaching 전송", async () => {
            const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                onProgress?.("client-started");
                return { ok: false, reason: "Timed out ... no gate became actionable", durationMs: 70_000 };
            });

            await expect(buildUsecase({ dispatchCreation }).execute("branch-1", params, TEST_PRINCIPAL))
                .resolves.toEqual(expect.objectContaining({
                    ok: false,
                    fallbackHint: "iframe",
                    failedStep: "client-started",
                    code: "DOCUMENT_DISPATCH_FAILED",
                    outcome: "NOT_APPLIED",
                    recovery: RECOVERY_NONE,
                }));
        });

        it("never offers the iframe once 전송 was already clicked", async () => {
            const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                onProgress?.("client-started");
                onProgress?.("info-inserted");
                onProgress?.("creating"); // emitted at the moment 전송 is clicked
                return { ok: false, reason: "eformsign SDK completed without a success callback", durationMs: 90_000 };
            });

            const result = await buildUsecase({
                dispatchCreation,
                remoteDocuments: [
                    {
                        id: "ambiguous-1",
                        created_date: Date.now(),
                        document_name: "김고객 산모신생아건강관리서비스 계약서",
                    },
                    {
                        id: "ambiguous-2",
                        created_date: Date.now(),
                        document_name: "김고객 산모신생아건강관리서비스 계약서",
                    },
                ],
            }).execute("branch-1", params, TEST_PRINCIPAL);

            // Reopening the editor here is what duplicates a contract that may
            // already have gone out, so this hint must never be "iframe".
            expect(result).toEqual(expect.objectContaining({
                ok: false,
                reason: "remote_unconfirmed",
                fallbackHint: "manual_check",
                code: "REMOTE_DOCUMENT_UNCONFIRMED",
                outcome: "UNKNOWN",
                recovery: RECOVERY_CHECK_STATUS,
            }));
        });

        it("adopts the document when a post-send failure turns out to have sent it", async () => {
            const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                onProgress?.("creating");
                return { ok: false, reason: "eformsign SDK completed without a success callback", durationMs: 90_000 };
            });
            const createDoc = jest.fn().mockResolvedValue(undefined);

            const result = await buildUsecase({
                dispatchCreation,
                createDoc,
                remoteDocuments: [{
                    id: "recovered-1",
                    created_date: Date.now(),
                    document_name: "김고객 산모신생아건강관리서비스 계약서",
                }],
            }).execute("branch-1", params, TEST_PRINCIPAL);

            expect(result).toEqual(expect.objectContaining({ ok: true, documentId: "recovered-1" }));
            expect(createDoc).toHaveBeenCalledWith("branch-1", expect.objectContaining({
                documentId: "recovered-1",
                clientId: 7,
            }));
        });

        it("adopts a fixed-title contract by matching its customer field", async () => {
            const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                onProgress?.("creating");
                return { ok: false, reason: "missing callback", durationMs: 90_000 };
            });
            const fetchOne = jest.fn().mockResolvedValue({
                id: "fixed-title-1",
                current_status: {
                    status_type: "060",
                    step_type: "05",
                    step_index: "2",
                    step_name: "이용자 서명",
                },
                fields: [{ id: "이용자 성명", value: "김고객" }],
            });

            await expect(buildUsecase({
                dispatchCreation,
                fetchOne,
                remoteDocuments: [{
                    id: "fixed-title-1",
                    created_date: Date.now(),
                    document_name: "산모신생아건강관리서비스 계약서",
                }],
            }).execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
                ok: true,
                documentId: "fixed-title-1",
            }));
            expect(fetchOne).toHaveBeenCalledWith("access-token", "fixed-title-1");
        });

        it("waits for a newly created document to become visible before reporting failure", async () => {
            jest.useFakeTimers();
            try {
                const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                    onProgress?.("creating");
                    return { ok: false, reason: "missing callback", durationMs: 1_000 };
                });
                const fetchAll = jest.fn()
                    .mockResolvedValueOnce([])
                    .mockResolvedValueOnce([{
                        id: "delayed-1",
                        created_date: Date.now(),
                        document_name: "김고객 산모신생아건강관리서비스 계약서",
                    }]);

                const resultPromise = buildUsecase({ dispatchCreation, fetchAll })
                    .execute("branch-1", params, TEST_PRINCIPAL);
                await jest.advanceTimersByTimeAsync(500);

                await expect(resultPromise).resolves.toEqual(expect.objectContaining({
                    ok: true,
                    documentId: "delayed-1",
                }));
                expect(fetchAll).toHaveBeenCalledTimes(2);
            } finally {
                jest.useRealTimers();
            }
        });

        it("retries a transient remote-list failure before reporting an unknown outcome", async () => {
            jest.useFakeTimers();
            try {
                const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                    onProgress?.("creating");
                    return { ok: false, reason: "missing callback", durationMs: 1_000 };
                });
                const fetchAll = jest.fn()
                    .mockRejectedValueOnce(new Error("temporary 502"))
                    .mockResolvedValueOnce([{
                        id: "recovered-after-502",
                        created_date: Date.now(),
                        document_name: "김고객 산모신생아건강관리서비스 계약서",
                    }]);

                const resultPromise = buildUsecase({ dispatchCreation, fetchAll })
                    .execute("branch-1", params, TEST_PRINCIPAL);
                await jest.advanceTimersByTimeAsync(500);

                await expect(resultPromise).resolves.toEqual(expect.objectContaining({
                    ok: true,
                    documentId: "recovered-after-502",
                }));
                expect(fetchAll).toHaveBeenCalledTimes(2);
            } finally {
                jest.useRealTimers();
            }
        });

        it("stops remote reconciliation before the proxy timeout when detail reads stall", async () => {
            jest.useFakeTimers();
            try {
                const dispatchCreation = jest.fn().mockImplementation(async ({ onProgress }) => {
                    onProgress?.("creating");
                    return { ok: false, reason: "missing callback", durationMs: 1_000 };
                });
                const fetchAll = jest.fn().mockResolvedValue(
                    Array.from({ length: 10 }, (_, index) => ({
                        id: `candidate-${index + 1}`,
                        created_date: Date.now(),
                        document_name: "산모신생아건강관리서비스 계약서",
                    })),
                );
                const fetchOne = jest.fn().mockImplementation(() => new Promise(() => undefined));
                let settled = false;

                void buildUsecase({ dispatchCreation, fetchAll, fetchOne })
                    .execute("branch-1", params, TEST_PRINCIPAL)
                    .then(() => { settled = true; });
                await jest.advanceTimersByTimeAsync(160_000);
                await Promise.resolve();

                expect(settled).toBe(true);
            } finally {
                jest.useRealTimers();
            }
        });
    });

    it("rejects a recent pending duplicate and allows force", async () => {
        const dispatchCreation = jest.fn().mockResolvedValue({ ok: false, reason: "stop", durationMs: 1 });
        const repository = { findByClientId: jest.fn().mockResolvedValue([{
            documentId: "existing-1",
            templateId: "template-1",
            statusType: "060",
            createdDate: new Date(),
        }]) };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
            { dispatchCreation } as never,
            { findByArea: jest.fn().mockResolvedValue({ templateId: "template-1" }) } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn() } as never,
            repository as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
        );
        const params = { clientId: 7, contractData: { area: "seoul" } as never };

        await expect(usecase.execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            reason: "duplicate_pending_document",
            existingDocumentId: "existing-1",
            code: "DUPLICATE_PENDING_DOCUMENT",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));
        await usecase.execute("branch-1", { ...params, force: true }, TEST_PRINCIPAL);
        expect(dispatchCreation).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["040", true],
        ["045", true],
        ["041", true],
        ["060", true],
        // 071 (reviewer rejection, 계약-04) is a live contract now: it blocks a duplicate send.
        ["070", true],
        ["071", true],
        ["080", false],
        ["042", false],
        ["090", false],
        ["099", false],
        ["003", false],
    ])("duplicate-send guard for a same-template %s document inside the window blocks=%s", async (statusType, blocks) => {
        const dispatchCreation = jest.fn().mockResolvedValue({ ok: false, reason: "stop", durationMs: 1 });
        const repository = { findByClientId: jest.fn().mockResolvedValue([{
            documentId: "existing-1",
            templateId: "template-1",
            statusType,
            createdDate: new Date(),
        }]) };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
            { dispatchCreation } as never,
            { findByArea: jest.fn().mockResolvedValue({ templateId: "template-1" }) } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn() } as never,
            repository as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
        );

        const result = await usecase.execute(
            "branch-1",
            { clientId: 7, contractData: { area: "seoul" } as never },
            TEST_PRINCIPAL,
        );

        if (blocks) {
            expect(result).toEqual(expect.objectContaining({
                reason: "duplicate_pending_document",
                existingDocumentId: "existing-1",
            }));
            expect(dispatchCreation).not.toHaveBeenCalled();
        } else {
            expect(result).not.toEqual(expect.objectContaining({ reason: "duplicate_pending_document" }));
            expect(dispatchCreation).toHaveBeenCalledTimes(1);
        }
    });

    describe("duplicate-send guard and voided (파기) contracts", () => {
        const buildGuardUsecase = (rows: Array<Record<string, unknown>>) => {
            const dispatchCreation = jest.fn().mockResolvedValue({ ok: false, reason: "stop", durationMs: 1 });
            const repository = { findByClientId: jest.fn().mockResolvedValue(rows) };
            const usecase = legacyUsecase(
                { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
                { dispatchCreation } as never,
                { findByArea: jest.fn().mockResolvedValue({ templateId: "template-1" }) } as never,
                createCredentialBoundary() as never,
                { execute: jest.fn() } as never,
                { execute: jest.fn() } as never,
                { emit: jest.fn() } as never,
                { findById: jest.fn() } as never,
                { assertLiveAssignedProvider: jest.fn() } as never,
                repository as never,
                { execute: jest.fn() } as never,
                createWorkflowClient() as never,
            );
            return { usecase, dispatchCreation };
        };
        const params = { clientId: 7, contractData: { area: "seoul" } as never };
        const recentRow = (overrides: Record<string, unknown>) => ({
            documentId: "existing-1",
            templateId: "template-1",
            statusType: "060",
            createdDate: new Date(),
            isVoided: false,
            ...overrides,
        });

        it("lets a new contract go out right after a void: a recent voided row no longer blocks", async () => {
            const { usecase, dispatchCreation } = buildGuardUsecase([
                recentRow({ isVoided: true, voidedAt: new Date() }),
            ]);

            const result = await usecase.execute("branch-1", params, TEST_PRINCIPAL);

            expect(result).not.toEqual(expect.objectContaining({ reason: "duplicate_pending_document" }));
            expect(dispatchCreation).toHaveBeenCalledTimes(1);
        });

        it("still blocks on a recent non-voided row (control)", async () => {
            const { usecase, dispatchCreation } = buildGuardUsecase([recentRow({ isVoided: false })]);

            await expect(usecase.execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
                reason: "duplicate_pending_document",
                existingDocumentId: "existing-1",
            }));
            expect(dispatchCreation).not.toHaveBeenCalled();
        });

        it("names the live row when a voided row and a live row are both recent", async () => {
            const { usecase, dispatchCreation } = buildGuardUsecase([
                recentRow({ documentId: "voided-1", isVoided: true }),
                recentRow({ documentId: "live-2", isVoided: false }),
            ]);

            await expect(usecase.execute("branch-1", params, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
                reason: "duplicate_pending_document",
                existingDocumentId: "live-2",
            }));
            expect(dispatchCreation).not.toHaveBeenCalled();
        });
    });

    it.each([
        ["040", "철회 요청"],
        ["045", "철회 요청"],
        ["041", "서명 단계"],
        ["060", "서명 단계"],
        ["042", "거부"],
        // 071 left the rejected set (계약-04) but the detail written for it stays "거부".
        ["071", "거부"],
        ["003", "완료"],
    ])("stores the same statusDetail as the webhook for a %s document after headless creation", async (statusType, statusDetail) => {
        const createEformsignDocUsecase = { execute: jest.fn().mockResolvedValue(undefined) };
        const usecase = legacyUsecase(
            {
                resolveEffectiveTemplateId,
                generateDispatchOptions: jest.fn().mockReturnValue({
                    mode: { type: "01" },
                    prefill: { document_name: "산모신생아건강관리서비스 계약서" },
                }),
            } as never,
            { dispatchCreation: jest.fn().mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 }) } as never,
            { findByArea: jest.fn().mockResolvedValue(null) } as never,
            createCredentialBoundary() as never,
            createEformsignDocUsecase as never,
            {
                execute: jest.fn().mockResolvedValue({
                    template: { id: "template-1", name: "서구 계약서" },
                    current_status: {
                        status_type: statusType,
                        step_type: "05",
                        step_index: "2",
                        step_name: "서명 단계",
                        expired_date: 0,
                        _expired: false,
                    },
                }),
            } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn().mockResolvedValue({ name: "김고객", phone: CLIENT_FALLBACK_PHONE }) } as never,
            { assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 10 }) } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
        );

        await usecase.execute("branch-1", {
            clientId: 7,
            progressId: "progress-1",
            contractData: { customerName: "김고객", customerContact: CUSTOMER_PHONE } as never,
        }, TEST_PRINCIPAL);

        expect(createEformsignDocUsecase.execute).toHaveBeenCalledWith(
            "branch-1",
            expect.objectContaining({ documentId: "doc-1", statusType, statusDetail }),
        );
    });

    it("does not start a second creation while the same client operation is in progress", async () => {
        const headlessService = { dispatchCreation: jest.fn() };
        const getAccessTokenUsecase = { execute: jest.fn() };
        const operationLock = {
            runExclusive: jest.fn().mockRejectedValue(new EformsignOperationAlreadyRunningError()),
        };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headlessService as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn() } as never,
            { findByClientId: jest.fn() } as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
            operationLock as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: {} as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "operation_in_progress",
            fallbackHint: "manual_check",
            code: "DOCUMENT_DISPATCH_IN_PROGRESS",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));
        expect(getAccessTokenUsecase.execute).not.toHaveBeenCalled();
        expect(headlessService.dispatchCreation).not.toHaveBeenCalled();
    });

    it("reports an unavailable operation lock as a refusal that was not applied", async () => {
        const headlessService = { dispatchCreation: jest.fn() };
        const operationLock = {
            runExclusive: jest.fn().mockRejectedValue(new EformsignOperationLockUnavailableError("redis unavailable")),
        };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headlessService as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn() } as never,
            { findByClientId: jest.fn() } as never,
            { execute: jest.fn() } as never,
            createWorkflowClient() as never,
            operationLock as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: {} as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "operation_lock_unavailable",
            fallbackHint: "manual_check",
            code: "DOCUMENT_LOCK_UNAVAILABLE",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));
        expect(headlessService.dispatchCreation).not.toHaveBeenCalled();
    });

    it("reports a lost operation lock as a refusal that was not applied", async () => {
        const headlessService = { dispatchCreation: jest.fn() };
        const operationLock = {
            runExclusive: jest.fn(async (
                _key: unknown,
                run: (lease: { isHeld: () => boolean }) => unknown,
            ) => run({ isHeld: () => false })),
        };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn().mockReturnValue({}), resolveEffectiveTemplateId } as never,
            headlessService as never,
            { findByArea: jest.fn().mockResolvedValue(null) } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn().mockResolvedValue(null) } as never,
            { assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
            operationLock as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: { caretaker1Contact: "010-1111-2222" } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason: "operation_lock_lost",
            fallbackHint: "manual_check",
            code: "DOCUMENT_LOCK_LOST",
            outcome: "NOT_APPLIED",
            recovery: RECOVERY_NONE,
        }));
        expect(headlessService.dispatchCreation).not.toHaveBeenCalled();
    });

    it.each([
        ["already_accepted", "dispatch_already_accepted", "DISPATCH_ALREADY_ACCEPTED"],
        ["uncertain", "dispatch_uncertain_manual_reconciliation_required", "DISPATCH_UNCERTAIN"],
    ])("reports a %s dispatch claim as an unknown outcome needing a status check", async (
        disposition,
        reason,
        code,
    ) => {
        const headlessService = { dispatchCreation: jest.fn() };
        const dispatchBoundary = {
            claim: jest.fn().mockResolvedValue({
                disposition,
                intent: { id: "intent-1", providerDocumentId: "remote-9" },
            }),
            markAccepted: jest.fn(),
            markUncertain: jest.fn(),
            releaseBeforeSend: jest.fn(),
        };
        const usecase = legacyUsecase(
            { generateDispatchOptions: jest.fn(), resolveEffectiveTemplateId } as never,
            headlessService as never,
            { findByArea: jest.fn() } as never,
            createCredentialBoundary() as never,
            { execute: jest.fn() } as never,
            { execute: jest.fn() } as never,
            { emit: jest.fn() } as never,
            { findById: jest.fn() } as never,
            { assertLiveAssignedProvider: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
            { findByClientId: jest.fn().mockResolvedValue([]) } as never,
            { execute: jest.fn().mockResolvedValue([]) } as never,
            createWorkflowClient() as never,
            undefined,
            dispatchBoundary as never,
        );

        await expect(usecase.execute("branch-1", {
            clientId: 7,
            contractData: { caretaker1Contact: "010-1111-2222" } as never,
        }, TEST_PRINCIPAL)).resolves.toEqual(expect.objectContaining({
            ok: false,
            reason,
            code,
            outcome: "UNKNOWN",
            recovery: RECOVERY_CHECK_STATUS,
        }));
        expect(headlessService.dispatchCreation).not.toHaveBeenCalled();
    });
});
