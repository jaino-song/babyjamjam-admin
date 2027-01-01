import { AgentActionCertainFailureError } from "application/agent/action-coordinator.service";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { ContractExternalAgentCapabilitiesProvider } from "./contract-external-agent-capabilities.provider";

describe("ContractExternalAgentCapabilitiesProvider approval-bound dispatch", () => {
    const TEMPLATE_UNAVAILABLE_ERROR = "Contract template is unavailable";

    const context = {
        principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
        sessionId: "session-a",
        traceId: "trace-a",
        locale: "ko",
        actionId: "action-a",
    } as const;

    const client = (overrides: Record<string, unknown> = {}) => ({
        id: 7,
        name: "김고객",
        address: "인천",
        phone: "010-1111-2222",
        birthday: "900101",
        startDate: new Date("2026-08-03T00:00:00.000Z"),
        endDate: new Date("2026-08-17T00:00:00.000Z"),
        fullPrice: "100000",
        grant: "50000",
        actualPrice: "50000",
        duration: 15,
        ...overrides,
    });

    const template = (overrides: Record<string, unknown> = {}) => ({
        id: "area-template-1",
        areaId: "area-1",
        templateId: "template-1",
        templateName: "표준계약서",
        ...overrides,
    });

    function setup(currentClient = client(), currentTemplates = [template()]) {
        const createAndSend = { execute: jest.fn().mockResolvedValue({ success: true, documentId: "remote-1" }) };
        const adoptEformsignDoc = { execute: jest.fn().mockResolvedValue({ documentId: "remote-1" }) };
        const credentialBoundary = {
            withCredentials: jest.fn(async (
                _principal: unknown,
                _capability: unknown,
                operation: (credentials: { accessToken: string; refreshToken: string }) => unknown,
            ) => operation({ accessToken: "token", refreshToken: "refresh-token" })),
        };
        const fetchDocument = { execute: jest.fn() };
        const transaction = { agent_action: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: typeof transaction) => Promise<unknown>) => operation(transaction)),
        };
        const areaTemplateService = { findAll: jest.fn().mockResolvedValue(currentTemplates) };
        const provider = new ContractExternalAgentCapabilitiesProvider(
            createAndSend as never,
            adoptEformsignDoc as never,
            credentialBoundary as never,
            fetchDocument as never,
            { execute: jest.fn().mockResolvedValue(currentClient) } as never,
            areaTemplateService as never,
            { findByIdForUpdate: jest.fn().mockResolvedValue(currentClient) } as never,
            prisma as never,
        );
        return { provider, createAndSend, adoptEformsignDoc, credentialBoundary, fetchDocument, transaction, prisma, areaTemplateService };
    }

    async function inspectDispatch(
        provider: ContractExternalAgentCapabilitiesProvider,
        templateName = "표준계약서",
    ) {
        const capability = provider.getCapabilities().find((entry) => entry.meta.name === "contracts.dispatch")!;
        const inspection = await capability.inspect!(context, {
            clientId: 7,
            templateId: "template-1",
            templateName,
        });
        return { capability, inspection };
    }

    it("rejects inspection for missing and foreign branch templates without enumeration", async () => {
        for (const currentTemplates of [[], [template({ templateId: "template-foreign", templateName: "다른 지점 계약서" })]]) {
            const { provider, createAndSend, areaTemplateService } = setup(client(), currentTemplates);
            const capability = provider.getCapabilities()[0]!;

            await expect(capability.inspect!(context, {
                clientId: 7,
                templateId: "template-1",
                templateName: "caller-controlled name",
            })).rejects.toThrow(TEMPLATE_UNAVAILABLE_ERROR);

            expect(areaTemplateService.findAll).toHaveBeenCalledWith("branch-a");
            expect(createAndSend.execute).not.toHaveBeenCalled();
        }
    });

    it("binds the canonical branch template metadata instead of caller-supplied names", async () => {
        const { provider } = setup(client(), [template({ templateName: "지점 표준 계약서" })]);
        const { inspection } = await inspectDispatch(provider, "caller-controlled name");

        expect(inspection.targetSnapshot).toEqual(expect.objectContaining({
            areaId: "area-1",
            templateId: "template-1",
            templateName: "지점 표준 계약서",
        }));
        expect(inspection.summary).toContain("지점 표준 계약서");
        expect(inspection.summary).not.toContain("caller-controlled name");
    });

    it("resolves canonical templates for direct execution before calling the provider", async () => {
        const { provider, createAndSend, areaTemplateService } = setup(client(), [template({ templateName: "지점 표준 계약서" })]);
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.execute(context, {
            clientId: 7,
            templateId: "template-1",
            templateName: "caller-controlled name",
        })).resolves.toEqual({ success: true, documentId: "remote-1", status: "sent" });

        expect(areaTemplateService.findAll).toHaveBeenCalledWith("branch-a");
        expect(createAndSend.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            templateId: "template-1",
            templateName: "지점 표준 계약서",
            idempotencyKey: "action-a",
        }), context.principal);
    });

    it("rejects direct execution for a removed template before any provider call", async () => {
        const { provider, createAndSend } = setup(client(), []);
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.execute(context, {
            clientId: 7,
            templateId: "template-1",
            templateName: "caller-controlled name",
        })).rejects.toThrow(TEMPLATE_UNAVAILABLE_ERROR);

        expect(createAndSend.execute).not.toHaveBeenCalled();
    });

    it.each([
        "2026-09-15T03:04:05.678Z",
        "2027-12-31T23:59:59.999Z",
        "2028-01-01T00:00:00.000Z",
    ])("exposes only dispatch and keeps a complete approval snapshot without contact at %s", async (inspectionTime) => {
        jest.useFakeTimers({
            now: new Date(inspectionTime),
            doNotFake: [
                "hrtime",
                "nextTick",
                "performance",
                "queueMicrotask",
                "requestAnimationFrame",
                "cancelAnimationFrame",
                "requestIdleCallback",
                "cancelIdleCallback",
                "setImmediate",
                "clearImmediate",
                "setInterval",
                "clearInterval",
                "setTimeout",
                "clearTimeout",
            ],
        });
        try {
            const { provider } = setup();
            const capabilities = provider.getCapabilities();
            expect(capabilities.map((entry) => entry.meta.name)).toEqual(["contracts.dispatch"]);

            const { inspection } = await inspectDispatch(provider);
            expect(inspection.targetSnapshot).toEqual({
                clientId: 7,
                areaId: "area-1",
                templateId: "template-1",
                templateName: "표준계약서",
                startDate: "2026-08-03",
                endDate: "2026-08-17",
                duration: 15,
                fullPrice: "100000",
                grant: "50000",
                actualPrice: "50000",
                effectiveDate: inspectionTime,
                includesSensitiveFields: true,
            });
            expect((inspection.targetSnapshot as Record<string, unknown>)["effectiveDate"]).not.toBe(
                (inspection.targetSnapshot as Record<string, unknown>)["startDate"],
            );
            expect(inspection.summary).toBe("김고객 고객에게 표준계약서 계약서를 발송합니다. 민감 필드를 포함해 전송합니다.");
            expect(inspection.summary).not.toMatch(/[•*]|\d[\d -]{7,}\d/);
            expect(JSON.stringify(inspection.targetSnapshot)).not.toMatch(/[•*]|@|010[-\d]+/);

            const serializedInspection = JSON.stringify(inspection);
            expect(serializedInspection).not.toContain("010-1111-2222");
            expect(serializedInspection).not.toContain("인천");
            expect(serializedInspection).not.toContain("900101");
        } finally {
            jest.useRealTimers();
        }
    });

    it("fails inspection as a certain failure when the contract client left the branch", async () => {
        const { provider, createAndSend } = setup(null as never);
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.inspect!(context, {
            clientId: 7,
            templateId: "template-1",
        })).rejects.toBeInstanceOf(AgentActionCertainFailureError);

        expect(createAndSend.execute).not.toHaveBeenCalled();
    });

    it("refuses dispatch when the locked target changed after preliminary revalidation", async () => {
        const original = client();
        const changed = client({ name: "다른 고객" });
        const { provider, createAndSend } = setup(changed, [template()]);
        const { inspection } = await inspectDispatch(provider);

        await expect(provider.getCapabilities()[0]!.executeApprovedTarget!({
            ...context,
            approvedTargetSnapshot: inspection.targetSnapshot,
        }, {
            clientId: original.id,
            templateId: "template-1",
        }, clientAgentTargetVersion(original as never))).rejects.toBeInstanceOf(AgentActionCertainFailureError);

        expect(createAndSend.execute).not.toHaveBeenCalled();
    });

    it("stages the exact client projection before sending and never re-reads it in the usecase", async () => {
        const current = client();
        const { provider, createAndSend, transaction } = setup(current, [template({ templateName: "지점 표준 계약서" })]);
        const { capability, inspection } = await inspectDispatch(provider);

        await expect(capability.executeApprovedTarget!({
            ...context,
            approvedTargetSnapshot: inspection.targetSnapshot,
        }, {
            clientId: current.id,
            templateId: "template-1",
            templateName: "표준계약서",
        }, clientAgentTargetVersion(current as never))).resolves.toEqual({
            success: true,
            documentId: "remote-1",
            status: "sent",
        });

        expect(transaction.agent_action.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "action-a", capability: "contracts.dispatch", status: "executing" }),
            data: expect.objectContaining({ effectReceipt: expect.objectContaining({ result: expect.objectContaining({
                clientSnapshot: expect.objectContaining({ name: "김고객", startDate: "2026-08-03T00:00:00.000Z" }),
            }) }) }),
        }));
        expect(createAndSend.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            clientSnapshot: expect.objectContaining({
                name: "김고객",
                phone: "010-1111-2222",
                startDate: "2026-08-03T00:00:00.000Z",
                fallbackDate: (inspection.targetSnapshot as Record<string, unknown>)["effectiveDate"],
            }),
            templateId: "template-1",
            templateName: "지점 표준 계약서",
            idempotencyKey: "action-a",
        }), context.principal);
    });

    it("rejects approved execution when a template is removed or changed after inspection", async () => {
        for (const currentTemplates of [[], [template({ templateName: "변경된 계약서" })]]) {
            const { provider, createAndSend, areaTemplateService } = setup(client(), [template({ templateName: "지점 표준 계약서" })]);
            const { inspection } = await inspectDispatch(provider, "caller-controlled name");
            areaTemplateService.findAll.mockResolvedValue(currentTemplates);
            const capability = provider.getCapabilities()[0]!;
            const input = {
                clientId: 7,
                templateId: "template-1",
                templateName: "caller-controlled name",
            };

            await expect(capability.revalidate!({
                ...context,
                approvedTargetSnapshot: inspection.targetSnapshot,
            }, input, clientAgentTargetVersion(client() as never))).resolves.toEqual(expect.objectContaining({
                valid: false,
                reason: TEMPLATE_UNAVAILABLE_ERROR,
            }));

            await expect(capability.executeApprovedTarget!({
                ...context,
                approvedTargetSnapshot: inspection.targetSnapshot,
            }, input, clientAgentTargetVersion(client() as never))).rejects.toThrow(TEMPLATE_UNAVAILABLE_ERROR);

            expect(createAndSend.execute).not.toHaveBeenCalled();
        }
    });

    it("rejects execution when the approved snapshot is missing or unsafe", async () => {
        const { provider, createAndSend } = setup();
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.executeApprovedTarget!(context, {
            clientId: 7,
            templateId: "template-1",
        }, clientAgentTargetVersion(client() as never))).rejects.toBeInstanceOf(AgentActionCertainFailureError);

        const { inspection } = await inspectDispatch(provider);
        await expect(capability.executeApprovedTarget!({
            ...context,
            approvedTargetSnapshot: {
                ...inspection.targetSnapshot,
                phoneLast4: "010-1111-2222",
            },
        }, {
            clientId: 7,
            templateId: "template-1",
        }, clientAgentTargetVersion(client() as never))).rejects.toBeInstanceOf(AgentActionCertainFailureError);

        expect(createAndSend.execute).not.toHaveBeenCalled();
    });

    it("rejects pre-deploy approval snapshots with phoneLast4 and requires a new proposal", async () => {
        const { provider, createAndSend, transaction } = setup();
        const { capability, inspection } = await inspectDispatch(provider);
        const approvedContext = {
            ...context,
            approvedTargetSnapshot: { ...inspection.targetSnapshot, phoneLast4: "••••2222" },
        };
        const input = { clientId: 7, templateId: "template-1" };
        await expect(capability.revalidate!(approvedContext, input, inspection.targetVersion!))
            .resolves.toEqual({ valid: false, currentVersion: inspection.targetVersion, reason: TEMPLATE_UNAVAILABLE_ERROR });
        await expect(capability.executeApprovedTarget!(approvedContext, input, inspection.targetVersion!))
            .rejects.toEqual(new AgentActionCertainFailureError("Contract approval details are missing or invalid; review a new proposal"));
        expect(createAndSend.execute).not.toHaveBeenCalled();
        expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it("keeps a temporary remote document uncertain instead of claiming it was dispatched", async () => {
        const { provider, fetchDocument, adoptEformsignDoc } = setup();
        fetchDocument.execute.mockResolvedValue({
            current_status: {
                status_type: "001",
                status_doc_detail: "서명 요청됨",
            },
        });
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.reconcile!(context, {
            clientId: 7,
            templateId: "template-1",
        }, { remoteDocumentId: "remote-1" })).resolves.toEqual({
            status: "uncertain",
            reason: "Provider status does not prove contract dispatch",
        });
        expect(fetchDocument.execute).toHaveBeenCalledWith("token", "remote-1");
        expect(adoptEformsignDoc.execute).toHaveBeenCalledWith("branch-a", {
            documentId: "remote-1",
            clientId: 7,
        }, context.principal);
    });

    it("reconciles a dispatched participant request as a successful dispatch", async () => {
        const { provider, fetchDocument } = setup();
        fetchDocument.execute.mockResolvedValue({
            current_status: {
                status_type: "060",
                status_doc_detail: "서명 요청됨",
            },
        });
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.reconcile!(context, {
            clientId: 7,
            templateId: "template-1",
        }, { remoteDocumentId: "remote-1" })).resolves.toEqual({
            status: "succeeded",
            result: {
                success: true,
                documentId: "remote-1",
                status: "서명 요청됨",
            },
        });
    });

    it("stays uncertain when local contract projection repair fails", async () => {
        const { provider, fetchDocument, adoptEformsignDoc } = setup();
        fetchDocument.execute.mockResolvedValue({
            current_status: {
                status_type: "060",
                status_doc_detail: "서명 요청됨",
            },
        });
        adoptEformsignDoc.execute.mockRejectedValue(new Error("database unavailable"));
        const capability = provider.getCapabilities()[0]!;

        await expect(capability.reconcile!(context, {
            clientId: 7,
            templateId: "template-1",
        }, { remoteDocumentId: "remote-1" })).resolves.toEqual({
            status: "uncertain",
            reason: "Local contract projection repair failed",
        });
    });

    describe("additive result contract classification", () => {
        const dispatchInput = {
            clientId: 7,
            templateId: "template-1",
            templateName: "표준계약서",
        };

        it("classifies an additive UNKNOWN outcome as uncertain even without legacy flags", async () => {
            const { provider, createAndSend } = setup();
            createAndSend.execute.mockResolvedValue({ success: false, outcome: "UNKNOWN" });
            const capability = provider.getCapabilities()[0]!;

            await expect(capability.execute(context, dispatchInput))
                .rejects.toMatchObject({ name: "AgentActionUncertainError" });
        });

        it("keeps legacy uncertain and remoteDocumentId failures classified as uncertain", async () => {
            const legacyUncertain = setup();
            legacyUncertain.createAndSend.execute.mockResolvedValue({ success: false, uncertain: true });
            await expect(legacyUncertain.provider.getCapabilities()[0]!.execute(context, dispatchInput))
                .rejects.toMatchObject({ name: "AgentActionUncertainError" });

            const legacyRemoteId = setup();
            legacyRemoteId.createAndSend.execute.mockResolvedValue({ success: false, remoteDocumentId: "remote-1" });
            await expect(legacyRemoteId.provider.getCapabilities()[0]!.execute(context, dispatchInput))
                .rejects.toMatchObject({ name: "AgentActionUncertainError" });
        });

        it("keeps a NOT_APPLIED outcome a certain failure without legacy flags", async () => {
            const { provider, createAndSend } = setup();
            createAndSend.execute.mockResolvedValue({
                success: false,
                code: "CLIENT_ASSIGNMENT_REQUIRED",
                outcome: "NOT_APPLIED",
            });
            const capability = provider.getCapabilities()[0]!;

            await expect(capability.execute(context, dispatchInput)).resolves.toEqual({
                success: false,
                status: "failed",
            });
        });

        it("classifies an additive UNKNOWN outcome as uncertain on the approval-bound path", async () => {
            const current = client();
            const { provider, createAndSend } = setup(current, [template()]);
            const { capability, inspection } = await inspectDispatch(provider);
            createAndSend.execute.mockResolvedValue({ success: false, outcome: "UNKNOWN" });

            await expect(capability.executeApprovedTarget!({
                ...context,
                approvedTargetSnapshot: inspection.targetSnapshot,
            }, dispatchInput, clientAgentTargetVersion(current as never)))
                .rejects.toMatchObject({ name: "AgentActionUncertainError" });
        });
    });
});
