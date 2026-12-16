import { BadRequestException, ConflictException } from "@nestjs/common";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { createHash } from "crypto";

import { sanitizeEformsignErrorMessage } from "../../../domain/utils/eformsign-error-message";
import { codeOnlyProblemBody } from "../../utils/problem-bodies";
import { clientProblemBody } from "../../usecases/client/client-write-validation";
import { LegacyChatConfirmationService, hashLegacyChatPayload } from "../legacy-chat-confirmation.service";
import { ToolExecutorService, type ToolExecutionResult } from "../tool-executor.service";
import { EformsignDocEntity } from "domain/entities/eformsign-doc.entity";

const TEST_PRINCIPAL = { branchId: "branch-1", globalRole: "owner" };
type TestExecutor = Omit<ToolExecutorService, "execute"> & {
    execute(branchId: string, toolName: string, args: Record<string, unknown>): Promise<ToolExecutionResult>;
};

type ServiceMocks = {
    clientService: {
        findAllPaginated: jest.Mock;
        findById: jest.Mock;
        create: jest.Mock;
        update: jest.Mock;
        findAll: jest.Mock;
        findByFilter: jest.Mock;
        terminateService: jest.Mock;
        requestReplacement: jest.Mock;
    };
    employeeService: {
        findAll: jest.Mock;
        findById: jest.Mock;
        create: jest.Mock;
        update: jest.Mock;
        delete: jest.Mock;
        findAllOpenToNextWork: jest.Mock;
        findByWorkArea: jest.Mock;
        findByGrade: jest.Mock;
        changeOpenStatus: jest.Mock;
    };
    messageService: {
        findAll: jest.Mock;
        create: jest.Mock;
        update: jest.Mock;
        delete: jest.Mock;
    };
    areaTemplateService: {
        findAll: jest.Mock;
        findByArea: jest.Mock;
    };
    eformsignDocService: {
        createAndSendContract: jest.Mock;
        findByDocumentId: jest.Mock;
        findByClientId: jest.Mock;
        findAll: jest.Mock;
    };
    voucherPriceInfoService: {
        list: jest.Mock;
        findByType: jest.Mock;
    };
    bankAccountInfoService: {
        findAll: jest.Mock;
        findByArea: jest.Mock;
    };
    employeeScheduleService: {
        findAll: jest.Mock;
        findByPrimaryEmployeeId: jest.Mock;
        findBySecondaryEmployeeId: jest.Mock;
    };
};

function createExecutor(): { executor: TestExecutor; mocks: ServiceMocks } {
    const mocks: ServiceMocks = {
        clientService: {
            findAllPaginated: jest.fn().mockResolvedValue({
                data: [],
                total: 0,
                page: 1,
                totalPages: 0,
            }),
            findById: jest.fn().mockResolvedValue(null),
            create: jest.fn(),
            update: jest.fn(),
            findAll: jest.fn().mockResolvedValue([]),
            findByFilter: jest.fn().mockResolvedValue([]),
            terminateService: jest.fn(),
            requestReplacement: jest.fn(),
        },
        employeeService: {
            findAll: jest.fn().mockResolvedValue([]),
            findById: jest.fn().mockResolvedValue(null),
            create: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
            findAllOpenToNextWork: jest.fn().mockResolvedValue([]),
            findByWorkArea: jest.fn().mockResolvedValue([]),
            findByGrade: jest.fn().mockResolvedValue([]),
            changeOpenStatus: jest.fn(),
        },
        messageService: {
            findAll: jest.fn().mockResolvedValue([]),
            create: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
        },
        areaTemplateService: {
            findAll: jest.fn().mockResolvedValue([]),
            findByArea: jest.fn(),
        },
        eformsignDocService: {
            createAndSendContract: jest.fn(),
            findByDocumentId: jest.fn(),
            findByClientId: jest.fn(),
            findAll: jest.fn().mockResolvedValue([]),
        },
        voucherPriceInfoService: {
            list: jest.fn().mockResolvedValue([]),
            findByType: jest.fn().mockResolvedValue([]),
        },
        bankAccountInfoService: {
            findAll: jest.fn().mockResolvedValue([]),
            findByArea: jest.fn(),
        },
        employeeScheduleService: {
            findAll: jest.fn().mockResolvedValue([]),
            findByPrimaryEmployeeId: jest.fn().mockResolvedValue([]),
            findBySecondaryEmployeeId: jest.fn().mockResolvedValue([]),
        },
    };

    const realExecutor = new ToolExecutorService(
        mocks.clientService as never,
        mocks.employeeService as never,
        mocks.messageService as never,
        mocks.areaTemplateService as never,
        mocks.eformsignDocService as never,
        mocks.voucherPriceInfoService as never,
        mocks.bankAccountInfoService as never,
        mocks.employeeScheduleService as never,
    );

    const executeWithPrincipal = realExecutor.execute.bind(realExecutor);
    const executor = realExecutor as unknown as TestExecutor;
    executor.execute = (branchId, toolName, args) => executeWithPrincipal(
        branchId,
        toolName,
        args,
        TEST_PRINCIPAL,
    );

    return { executor, mocks };
}

describe("ToolExecutorService", () => {
    it.each([true, false])("contract reads preserve all fields and display voided=%s without actor identity", async (isVoided) => {
        const { executor, mocks } = createExecutor();
        const doc = EformsignDocEntity.reconstitute({
            id: 42, documentId: "doc-1", clientId: 7, createdDate: new Date("2026-01-01"), updatedDate: new Date("2026-01-01"),
            statusType: "050", statusDetail: "완료", stepType: "05", stepIndex: "1", stepName: "이용자", stepRecipientType: "02", stepRecipientName: "산모", stepRecipientSms: "01012345678", expired: false, expiredDate: new Date("2027-01-01"),
            voidedAt: isVoided ? new Date() : null, voidedBy: "private-actor-id",
        });
        mocks.eformsignDocService.findByDocumentId.mockResolvedValue(doc);
        mocks.eformsignDocService.findByClientId.mockResolvedValue([doc]);
        mocks.eformsignDocService.findAll.mockResolvedValue([doc]);
        const status = await executor.execute("branch-1", "getContractStatus", { documentId: "doc-1" });
        const clientStatus = await executor.execute("branch-1", "getContractStatus", { clientId: 7 });
        const list = await executor.execute("branch-1", "listAllContracts", {});
        for (const result of [status, clientStatus, list]) {
            expect(result.success).toBe(true);
            const data = JSON.parse(JSON.stringify(result.data));
            expect(Array.isArray(data) ? data[0] : data).toMatchObject({ documentId: "doc-1", statusType: isVoided ? "voided" : "050", statusDetail: isVoided ? "파기됨" : "완료" });
            expect(JSON.stringify(data)).not.toContain("private-actor-id");
        }
        if (!isVoided) expect(status.data).toBe(doc);
        expect(doc.statusType).toBe("050");
    });
    it("should default missing search pagination but reject invalid provided values", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "searchClients", { query: "김" }))
            .resolves.toMatchObject({ success: true });
        expect(mocks.clientService.findAllPaginated).toHaveBeenCalledWith("branch-1", 1, 10, "김");

        mocks.clientService.findAllPaginated.mockClear();
        await expect(executor.execute("branch-1", "searchClients", { query: "김", page: "abc" }))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining("page") });
        expect(mocks.clientService.findAllPaginated).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "searchClients", { query: "김", limit: -1 }))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining("limit") });
    });

    it("should reject invalid required identifiers before calling downstream services", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "getClient", { clientId: "abc" }))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining("clientId") });
        expect(mocks.clientService.findById).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "getEmployee", { employeeId: 0 }))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining("employeeId") });
        expect(mocks.employeeService.findById).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "getContractStatus", { clientId: 0 }))
            .resolves.toMatchObject({ success: false, error: expect.stringContaining("clientId") });
        expect(mocks.eformsignDocService.findByClientId).not.toHaveBeenCalled();
    });

    it("should reject invalid creation and update numeric fields before mutation services run", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "createClient", {
            confirmed: true,
            name: "김산모",
            primaryEmployeeId: "nan",
            careCenter: false,
            voucherClient: true,
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("primaryEmployeeId") });
        expect(mocks.clientService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "requestEmployeeReplacement", {
            confirmed: true,
            clientName: "김산모",
            newPrimaryEmployeeName: "박관리",
            newSecondaryEmployeeId: 0,
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("newSecondaryEmployeeId") });
        expect(mocks.clientService.requestReplacement).not.toHaveBeenCalled();
    });

    it("should reject invalid optional year filters instead of passing NaN", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "getVoucherPriceByType", {
            type: "A통합1형",
            year: "soon",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("year") });
        expect(mocks.voucherPriceInfoService.findByType).not.toHaveBeenCalled();

        mocks.voucherPriceInfoService.list.mockResolvedValue([
            { id: 1, type: "A통합1형", duration: 10n, fullPrice: "100", grant: "50", actualPrice: "50", year: 2025 },
            { id: 2, type: "A통합1형", duration: 15n, fullPrice: "150", grant: "70", actualPrice: "80", year: 2026 },
        ]);

        await expect(executor.execute("branch-1", "listVoucherPrices", { year: 2026 }))
            .resolves.toMatchObject({
                success: true,
                data: [
                    expect.objectContaining({ id: 2, year: 2026 }),
                ],
            });
    });

    it("should reject non-boolean client flags instead of coercing strings", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "createClient", {
            confirmed: true,
            name: "김산모",
            primaryEmployeeId: 1,
            careCenter: "false",
            voucherClient: true,
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("careCenter") });
        expect(mocks.clientService.create).not.toHaveBeenCalled();

        mocks.clientService.create.mockResolvedValue({ id: 7, name: "김산모" });
        await expect(executor.execute("branch-1", "createClient", {
            confirmed: true,
            name: "김산모",
            primaryEmployeeId: 1,
            careCenter: false,
            voucherClient: true,
            breastPump: false,
        })).resolves.toMatchObject({ success: true });
        expect(mocks.clientService.create).not.toHaveBeenCalled();
    });

    it("should keep the structured client validation detail readable in tool failure text", () => {
        const error = new BadRequestException(clientProblemBody("CLIENT_SERVICE_PERIOD_INVALID", {
            pointer: "/endDate",
            code: "INVALID_VALUE",
            detail: "서비스 시작일은 종료일보다 늦을 수 없습니다.",
            location: "body",
        }));

        expect(sanitizeEformsignErrorMessage(error)).toContain("서비스 시작일은 종료일보다 늦을 수 없습니다.");
    });

    it("should reject non-boolean employee availability values", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "createEmployee", {
            confirmed: true,
            id: 1,
            name: "박관리",
            phone: "010-0000-0000",
            grade: "A",
            openToNextWork: "false",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("openToNextWork") });
        expect(mocks.employeeService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "changeEmployeeAvailability", {
            confirmed: true,
            employeeId: 1,
            available: "false",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("available") });
        expect(mocks.employeeService.changeOpenStatus).not.toHaveBeenCalled();
    });

    it("should honor employee availability filters during search", async () => {
        const { executor, mocks } = createExecutor();
        mocks.employeeService.findAll.mockResolvedValue([
            { id: 1, name: "김관리", phone: "010-1111-1111", grade: "A", openToNextWork: true },
            { id: 2, name: "김관리2", phone: "010-2222-2222", grade: "B", openToNextWork: false },
        ]);

        await expect(executor.execute("branch-1", "searchEmployees", {
            query: "김관리",
            openToNextWork: true,
        })).resolves.toMatchObject({
            success: true,
            data: [
                expect.objectContaining({ id: 1, openToNextWork: true }),
            ],
        });

        await expect(executor.execute("branch-1", "searchEmployees", {
            query: "김관리",
            openToNextWork: "true",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("openToNextWork") });
    });

    it("should reject missing required strings and invalid enum filters before service calls", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "createEmployee", {
            confirmed: true,
            phone: "010-0000-0000",
            grade: "A",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("name") });
        expect(mocks.employeeService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "createMessage", {
            confirmed: true,
            title: "공지",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("text") });
        expect(mocks.messageService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "updateMessage", {
            confirmed: true,
            messageId: 1,
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("title") });
        expect(mocks.messageService.update).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "createAndSendContract", {
            confirmed: true,
            clientId: 1,
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("areaId") });
        expect(mocks.areaTemplateService.findByArea).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "getClientsByFilter", {
            filter: "everything",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("filter") });
        expect(mocks.clientService.findByFilter).not.toHaveBeenCalled();
    });

    // The chat's 계약서 미발송 / 미완료 counts are the lengths of the same lists /clients/filtered
    // and the PWA digest serve, so they follow the dashboard's current-contract rule.
    it("getDashboardStats reports the contract counts from the shared filtered lists", async () => {
        const { executor, mocks } = createExecutor();
        mocks.clientService.findAll.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);
        mocks.clientService.findByFilter.mockImplementation(async (_branch: string, filter: string) => ({
            "starting-soon": [{ id: 1 }],
            "ending-soon": [{ id: 2 }, { id: 3 }],
            "incomplete-contracts": [{ id: 1 }, { id: 2 }, { id: 3 }],
            "no-contract": [{ id: 2 }],
        })[filter] ?? []);

        const result = await executor.execute("branch-1", "getDashboardStats", {});

        expect(result).toMatchObject({
            success: true,
            data: expect.objectContaining({ incompleteContractsCount: 3, noContractCount: 1 }),
        });
        expect(mocks.clientService.findByFilter).toHaveBeenCalledWith("branch-1", "no-contract");
        expect(mocks.clientService.findByFilter).toHaveBeenCalledWith("branch-1", "incomplete-contracts");
    });

    it.each(["1905-01-01", "2005-01-01", "1958-03-03"])("accepts ISO birthday %s before legacy tool confirmation", async (birthday) => {
        const { executor, mocks } = createExecutor();
        const result = await executor.execute("branch-1", "createClient", {
            confirmed: true, name: "김산모", primaryEmployeeId: 1,
            careCenter: false, voucherClient: true, birthday,
        });
        expect(result).toMatchObject({ success: true, requiresConfirmation: true });
        expect(mocks.clientService.create).not.toHaveBeenCalled();
    });

    it("should reject malformed date strings before mutation services run", async () => {
        const { executor, mocks } = createExecutor();

        await expect(executor.execute("branch-1", "createClient", {
            confirmed: true,
            name: "김산모",
            primaryEmployeeId: 1,
            careCenter: false,
            voucherClient: true,
            startDate: "2026-02-31",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("startDate") });
        expect(mocks.clientService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "createClient", {
            confirmed: true,
            name: "김산모",
            primaryEmployeeId: 1,
            careCenter: false,
            voucherClient: true,
            birthday: "2026-02-30",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("birthday") });
        expect(mocks.clientService.create).not.toHaveBeenCalled();

        await expect(executor.execute("branch-1", "createEmployee", {
            confirmed: true,
            name: "박관리",
            phone: "010-0000-0000",
            grade: "A",
            companyRegisteredDate: "tomorrow",
        })).resolves.toMatchObject({ success: false, error: expect.stringContaining("companyRegisteredDate") });
        expect(mocks.employeeService.create).not.toHaveBeenCalled();
    });

    describe("createAndSendContract uncertainty classification", () => {
        const chatContext = {
            userId: "user-1",
            branchId: "branch-1",
            sessionId: "session-1",
            globalRole: "owner",
            branchRole: "admin",
        };
        const dispatchArgs = { clientId: 7, areaId: "incheon" };

        async function dispatchWithResult(result: Record<string, unknown>) {
            const { mocks } = createExecutor();
            const prismaIntentRows: Array<Record<string, unknown>> = [];
            const prisma = {
                legacy_chat_confirmation_intent: {
                    create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
                        const row = {
                            id: `intent-${prismaIntentRows.length + 1}`,
                            expiresAt: new Date(Date.now() + 60_000),
                            ...data,
                        };
                        prismaIntentRows.push(row);
                        return Promise.resolve({ id: row.id, expiresAt: row.expiresAt });
                    }),
                    findFirst: jest.fn(({ where }: { where: { id: string } }) => {
                        const row = prismaIntentRows.find((entry) => entry["id"] === where.id);
                        return Promise.resolve(row ?? null);
                    }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            const confirmationService = new LegacyChatConfirmationService(prisma as never);
            const boundExecutor = new ToolExecutorService(
                mocks.clientService as never,
                mocks.employeeService as never,
                mocks.messageService as never,
                mocks.areaTemplateService as never,
                mocks.eformsignDocService as never,
                mocks.voucherPriceInfoService as never,
                mocks.bankAccountInfoService as never,
                mocks.employeeScheduleService as never,
                confirmationService,
            );
            mocks.areaTemplateService.findByArea.mockResolvedValue({
                areaId: "incheon",
                templateId: "template-1",
                templateName: "표준계약서",
            });
            mocks.eformsignDocService.createAndSendContract.mockResolvedValue(result);

            const proposal = await boundExecutor.execute(chatContext, "createAndSendContract", dispatchArgs, TEST_PRINCIPAL);
            const consumed = await confirmationService.consumeIntent(chatContext, {
                intentId: String(proposal.confirmationIntentId),
                nonce: String(proposal.confirmationNonce),
            });
            const authorized = await boundExecutor.executeAuthorized(
                chatContext,
                "createAndSendContract",
                dispatchArgs,
                consumed,
                TEST_PRINCIPAL,
            );
            return { result: authorized, mocks };
        }

        it("classifies an additive UNKNOWN outcome as uncertain", async () => {
            const { result, mocks } = await dispatchWithResult({
                success: false,
                error: "계약서 발송 결과 확인이 필요합니다",
                outcome: "UNKNOWN",
            });
            expect(result).toMatchObject({ success: false, uncertain: true });
            expect(mocks.eformsignDocService.createAndSendContract).toHaveBeenCalledTimes(1);
        });

        it("keeps legacy uncertain and remoteDocumentId failures classified as uncertain", async () => {
            const legacyUncertain = await dispatchWithResult({
                success: false,
                error: "계약서 발송 결과 확인이 필요합니다",
                uncertain: true,
            });
            expect(legacyUncertain.result).toMatchObject({ success: false, uncertain: true });

            const legacyRemoteId = await dispatchWithResult({
                success: false,
                error: "계약서 발송 결과 확인이 필요합니다",
                remoteDocumentId: "remote-1",
            });
            expect(legacyRemoteId.result).toMatchObject({ success: false, uncertain: true });
        });

        it("keeps a NOT_APPLIED outcome a certain failure without an uncertainty flag", async () => {
            const { result } = await dispatchWithResult({
                success: false,
                error: "고객의 제공인력 배정을 먼저 저장해 주세요.",
                code: "CLIENT_ASSIGNMENT_REQUIRED",
                outcome: "NOT_APPLIED",
            });
            expect(result).toEqual({
                success: false,
                error: "고객의 제공인력 배정을 먼저 저장해 주세요.",
                code: "CLIENT_ASSIGNMENT_REQUIRED",
                outcome: "NOT_APPLIED",
            });
        });
    });

    describe("additive problem classification on legacy failure results", () => {
        // Legacy consumers (mobile confirm route, ai-chat functionResponse, the
        // dashboard fast path) read success/error/message, so the code and
        // outcome ride along additively: the legacy envelope keys are unchanged.
        const authorizedContext = { userId: "user-1", branchId: "branch-1", sessionId: "session-1" };

        /** Produce a genuinely consumed intent: the executor requires the
         * WeakSet marker that only LegacyChatConfirmationService.consumeIntent
         * sets, so the guard cannot be satisfied by a hand-built object. */
        async function consumeIntent(toolName: string, args: Record<string, unknown>) {
            const nonceHashOf = (nonce: string): string => createHash("sha256").update(nonce).digest("hex");
            let stored: Record<string, unknown> | null = null;
            const prisma = {
                legacy_chat_confirmation_intent: {
                    create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
                        stored = { id: "intent-1", expiresAt: new Date(Date.now() + 60_000), ...data };
                        return Promise.resolve({ id: "intent-1", expiresAt: stored["expiresAt"] });
                    }),
                    findFirst: jest.fn().mockImplementation(() => Promise.resolve(stored)),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            const confirmationService = new LegacyChatConfirmationService(prisma as never);
            const proposal = await confirmationService.createIntent(authorizedContext, toolName, args);
            stored = {
                id: "intent-1",
                userId: authorizedContext.userId,
                branchId: authorizedContext.branchId,
                sessionId: authorizedContext.sessionId,
                toolName,
                payload: args,
                payloadHash: hashLegacyChatPayload(args),
                nonceHash: nonceHashOf(proposal.nonce),
                expiresAt: new Date(Date.now() + 60_000),
                consumedAt: null,
            };
            return confirmationService.consumeIntent(authorizedContext, {
                intentId: proposal.intentId,
                nonce: proposal.nonce,
            });
        }

        it("classifies CUD validation failures as VALIDATION_FAILED before any service runs", async () => {
            const { executor, mocks } = createExecutor();

            await expect(executor.execute("branch-1", "createClient", {
                confirmed: true,
                primaryEmployeeId: 1,
                careCenter: false,
                voucherClient: true,
            })).resolves.toMatchObject({
                success: false,
                code: "VALIDATION_FAILED",
                outcome: "NOT_APPLIED",
            });
            expect(mocks.clientService.create).not.toHaveBeenCalled();
        });

        it("classifies unknown tools as REQUEST_INVALID without exposing a stack", async () => {
            const { executor } = createExecutor();

            await expect(executor.execute("branch-1", "definitelyNotATool", {}))
                .resolves.toMatchObject({ success: false, code: "REQUEST_INVALID", outcome: "NOT_APPLIED" });
        });

        it("classifies an unconfirmed mutation attempt on the authorized path as ACCESS_DENIED", async () => {
            const { executor, mocks } = createExecutor();

            const result = await executor.executeAuthorized(
                authorizedContext,
                "createClient",
                { name: "김산모" },
                undefined,
            );
            expect(result).toMatchObject({ success: false, code: "ACCESS_DENIED", outcome: "NOT_APPLIED" });
            expect(mocks.clientService.create).not.toHaveBeenCalled();
        });

        it("reuses the registered code and outcome of a problem-body rejection in the read path", async () => {
            const { executor, mocks } = createExecutor();
            mocks.clientService.findAllPaginated.mockRejectedValue(new BadRequestException(
                codeOnlyProblemBody("RESOURCE_NOT_FOUND"),
            ));

            await expect(executor.execute("branch-1", "searchClients", { query: "김" }))
                .resolves.toMatchObject({
                    success: false,
                    code: "RESOURCE_NOT_FOUND",
                    outcome: "NOT_APPLIED",
                });
        });

        it("leaves an unclassified plain rejection on the read path as NOT_APPLIED", async () => {
            const { executor, mocks } = createExecutor();
            mocks.clientService.findAllPaginated.mockRejectedValue(new Error("database unavailable"));

            await expect(executor.execute("branch-1", "searchClients", { query: "김" }))
                .resolves.toMatchObject({ success: false, outcome: "NOT_APPLIED" });
        });

        it("marks an unclassified plain rejection on the confirmed mutation path as UNKNOWN", async () => {
            const { executor, mocks } = createExecutor();
            const intent = await consumeIntent("terminateClientService", { clientId: 7 });
            mocks.clientService.terminateService.mockRejectedValue(new Error("database unavailable"));

            const result = await executor.executeAuthorized(
                authorizedContext,
                "terminateClientService",
                { clientId: 7 },
                intent,
            );
            expect(result).toMatchObject({ success: false, outcome: "UNKNOWN" });
            expect(result).not.toHaveProperty("code");
        });

        it("keeps a problem-body rejection's own outcome on the confirmed mutation path", async () => {
            const { executor, mocks } = createExecutor();
            const intent = await consumeIntent("terminateClientService", { clientId: 7 });
            mocks.clientService.terminateService.mockRejectedValue(new ConflictException(
                codeOnlyProblemBody("REQUEST_CONFLICT"),
            ));

            const result = await executor.executeAuthorized(
                authorizedContext,
                "terminateClientService",
                { clientId: 7 },
                intent,
            );
            expect(result).toMatchObject({ success: false, code: "REQUEST_CONFLICT", outcome: "NOT_APPLIED" });
        });

        describe("legacy chat termination confirmation", () => {
            const actor = { ...authorizedContext, branchRole: "manager" };
            const client = { id: 7, name: "김산모", serviceStatus: "active" };
            const updatePayload = { clientId: 7, serviceStatus: "terminated" };
            const confirmedUpdatePayload = { ...updatePayload, terminationConfirmed: true };
            const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
                state: "estimate",
                terminatedOn: "2026-12-10",
                recordWindowClosesAt: "2026-12-10T15:00:00.000Z",
                endDate: { before: "2026-12-14", estimate: "2026-12-09", basis: "SETTLE" },
                sessionCount: { before: 10, estimate: 6 },
                sessionCut: {
                    duration: { before: 10, after: 6 },
                    fullPrice: { before: "2848000", after: "1708800" },
                    grant: { before: "2614000", after: "1568400" },
                    actualPrice: { before: "234000", after: "140400" },
                },
                cases: [],
            };

            function createTerminationExecutor(withPreview = true) {
                const { mocks } = createExecutor();
                const createIntent = jest.fn().mockResolvedValue({ intentId: "intent-1", nonce: "nonce-1" });
                const previewTermination = jest.fn().mockResolvedValue(estimate);
                mocks.clientService.findById.mockResolvedValue(client);
                mocks.clientService.findAllPaginated.mockResolvedValue({ data: [client] });
                mocks.clientService.update.mockResolvedValue(client);
                mocks.clientService.terminateService.mockResolvedValue(client);
                const executor = new ToolExecutorService(
                    mocks.clientService as never,
                    mocks.employeeService as never,
                    mocks.messageService as never,
                    mocks.areaTemplateService as never,
                    mocks.eformsignDocService as never,
                    mocks.voucherPriceInfoService as never,
                    mocks.bankAccountInfoService as never,
                    mocks.employeeScheduleService as never,
                    { createIntent } as never,
                    withPreview ? { previewTermination } as never : undefined,
                );
                return { executor, clientService: mocks.clientService, createIntent, previewTermination };
            }

            it("resolves the name once, binds the client ID, and names the client with the estimate", async () => {
                const { executor, clientService, createIntent, previewTermination } = createTerminationExecutor();
                const result = await executor.execute(actor, "updateClient", {
                    clientName: client.name,
                    serviceStatus: "terminated",
                });

                expect(clientService.findAllPaginated).toHaveBeenCalledTimes(1);
                expect(clientService.findAllPaginated).toHaveBeenCalledWith("branch-1", 1, 10, "김산모");
                expect(clientService.findById).toHaveBeenCalledTimes(1);
                expect(clientService.findById).toHaveBeenCalledWith("branch-1", 7);
                expect(createIntent).toHaveBeenCalledWith(actor, "updateClient", confirmedUpdatePayload);
                expect(previewTermination).toHaveBeenCalledWith("branch-1", 7, { actorUserId: "user-1", now: expect.any(Date) });
                expect(clientService.update).not.toHaveBeenCalled();
                expect(result).toMatchObject({
                    success: true,
                    requiresConfirmation: true,
                    confirmationIntentId: "intent-1",
                    confirmationMessage: [
                        "산모 김산모(#7)의 서비스를 중단할까요?",
                        "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.",
                        "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.",
                        "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.",
                        "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.",
                        "지금 기준 예상: 종료일 2026-12-09, 일수 6일, 총금액 1,708,800원, 정부지원금 1,568,400원, 본인부담금 140,400원",
                        "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.",
                    ].join("\n"),
                });
            });

            it("requires clientId or clientName before any lookup for a name edit", async () => {
                const { executor, clientService, createIntent } = createTerminationExecutor();
                await expect(executor.execute(actor, "updateClient", { name: client.name, serviceStatus: "terminated" }))
                    .resolves.toMatchObject({ success: false, code: "VALIDATION_FAILED", outcome: "NOT_APPLIED" });
                expect(clientService.findAllPaginated).not.toHaveBeenCalled();
                expect(clientService.findById).not.toHaveBeenCalled();
                expect(createIntent).not.toHaveBeenCalled();
            });

            it.each([
                [[], '"김산모" 산모를 찾을 수 없습니다'],
                [[client, { ...client, id: 8 }], '"김산모" 이름의 산모가 여러 명입니다'],
            ])("returns a lookup failure without creating an intent for matches %j", async (data, message) => {
                const { executor, clientService, createIntent } = createTerminationExecutor();
                clientService.findAllPaginated.mockResolvedValue({ data });

                await expect(executor.execute(actor, "updateClient", { clientName: client.name, serviceStatus: "terminated" }))
                    .resolves.toMatchObject({ success: false, error: expect.stringContaining(message), outcome: "NOT_APPLIED" });
                expect(clientService.findById).not.toHaveBeenCalled();
                expect(createIntent).not.toHaveBeenCalled();
            });

            it("returns RESOURCE_NOT_FOUND without an intent or preview when the client is missing", async () => {
                const { executor, clientService, createIntent, previewTermination } = createTerminationExecutor();
                clientService.findById.mockResolvedValue(null);

                await expect(executor.execute(actor, "updateClient", updatePayload))
                    .resolves.toMatchObject({ success: false, code: "RESOURCE_NOT_FOUND", outcome: "NOT_APPLIED" });
                expect(createIntent).not.toHaveBeenCalled();
                expect(previewTermination).not.toHaveBeenCalled();
            });

            it("keeps the ordinary confirmation for an already-terminated client", async () => {
                const { executor, clientService, createIntent, previewTermination } = createTerminationExecutor();
                clientService.findById.mockResolvedValue({ ...client, serviceStatus: "terminated" });
                const args = { ...updatePayload, phone: "01012345678" };

                await expect(executor.execute(actor, "updateClient", args)).resolves.toMatchObject({
                    success: true,
                    requiresConfirmation: true,
                    confirmationMessage: "산모 7의 정보를 수정하시겠습니까?",
                });
                expect(createIntent).toHaveBeenCalledWith(actor, "updateClient", args);
                expect(previewTermination).not.toHaveBeenCalled();
            });

            it.each([
                ["stores and executes a two-key payload", updatePayload],
                ["strips a model-supplied terminationConfirmed key before storing and executing the payload", confirmedUpdatePayload],
            ])("%s without the flag for an already-terminated client", async (_scenario, args) => {
                const { executor, clientService, createIntent, previewTermination } = createTerminationExecutor();
                clientService.findById.mockResolvedValue({ ...client, serviceStatus: "terminated" });

                await expect(executor.execute(actor, "updateClient", args)).resolves.toMatchObject({
                    requiresConfirmation: true,
                    confirmationMessage: "산모 7의 정보를 수정하시겠습니까?",
                });
                expect(createIntent).toHaveBeenCalledWith(actor, "updateClient", updatePayload);
                expect(previewTermination).not.toHaveBeenCalled();
                const [, , payload] = createIntent.mock.calls[0];
                const intent = await consumeIntent("updateClient", payload);

                await expect(executor.executeAuthorized(actor, "updateClient", intent.payload, intent))
                    .resolves.toMatchObject({ success: true });
                expect(clientService.update).toHaveBeenCalledWith("branch-1", 7, { serviceStatus: "terminated" });
            });

            it.each([{ name: "새 이름" }, { phone: "01012345678" }])(
                "refuses termination mixed with %j before creating an intent",
                async (otherEdit) => {
                    const { executor, createIntent, previewTermination } = createTerminationExecutor();
                    await expect(executor.execute(actor, "updateClient", { ...updatePayload, ...otherEdit })).resolves.toEqual({
                        success: false,
                        code: "REQUEST_CONFLICT",
                        outcome: "NOT_APPLIED",
                        error: "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.",
                    });
                    expect(createIntent).not.toHaveBeenCalled();
                    expect(previewTermination).not.toHaveBeenCalled();
                },
            );

            it("sets the confirmation flag and actor for a consumed termination-only update", async () => {
                const { executor, clientService } = createTerminationExecutor();
                const intent = await consumeIntent("updateClient", confirmedUpdatePayload);

                await expect(executor.executeAuthorized(actor, "updateClient", intent.payload, intent)).resolves.toEqual({
                    success: true,
                    data: { id: 7, name: "김산모", message: "산모 정보가 수정되었습니다" },
                });
                expect(clientService.update).toHaveBeenCalledWith("branch-1", 7, {
                    serviceStatus: "terminated", confirmTermination: true, actorUserId: "user-1",
                });
                expect(clientService.findAllPaginated).not.toHaveBeenCalled();
            });

            it("binds the dedicated termination tool and executes it with the actor and reason", async () => {
                const { executor, clientService, createIntent } = createTerminationExecutor();
                const args = { clientName: client.name, reason: "고객 요청" };
                await expect(executor.execute(actor, "terminateClientService", args)).resolves.toMatchObject({
                    requiresConfirmation: true,
                    confirmationMessage: expect.stringContaining("산모 김산모(#7)의 서비스를 중단할까요?"),
                });
                const payload = { clientId: 7, reason: "고객 요청", terminationConfirmed: true };
                expect(createIntent).toHaveBeenCalledWith(actor, "terminateClientService", payload);
                expect(clientService.terminateService).not.toHaveBeenCalled();
                const intent = await consumeIntent("terminateClientService", payload);

                await expect(executor.executeAuthorized(actor, "terminateClientService", intent.payload, intent)).resolves.toEqual({
                    success: true,
                    data: { id: 7, name: "김산모", message: "서비스가 종료되었습니다" },
                });
                expect(clientService.terminateService).toHaveBeenCalledWith("branch-1", 7, "고객 요청", "user-1");
                expect(clientService.findAllPaginated).toHaveBeenCalledTimes(1);
            });

            it("executes an older mixed intent without adding a confirmation flag", async () => {
                const { executor, clientService } = createTerminationExecutor();
                const edits = { phone: "01012345678", serviceStatus: "terminated" };
                const payload = { clientId: 7, ...edits };
                const intent = await consumeIntent("updateClient", payload);

                await executor.executeAuthorized(actor, "updateClient", intent.payload, intent);

                expect(clientService.update).toHaveBeenCalledWith("branch-1", 7, edits);
            });

            it.each(["unavailable", "failed", "no longer an estimate"])("keeps confirmation when preview is %s", async (condition) => {
                const { executor, previewTermination } = createTerminationExecutor(condition !== "unavailable");
                if (condition === "failed") previewTermination.mockRejectedValue(new Error("preview failed"));
                if (condition === "no longer an estimate") previewTermination.mockResolvedValue({ state: "legacy" });

                const result = await executor.execute(actor, "updateClient", updatePayload);

                expect(result).toMatchObject({
                    success: true,
                    requiresConfirmation: true,
                    confirmationMessage: expect.stringContaining("산모 김산모(#7)의 서비스를 중단할까요?"),
                });
                expect(result.confirmationMessage).not.toContain("지금 기준 예상");
                expect(result.confirmationMessage).not.toContain("오늘 23:59까지");
                expect(result.confirmationMessage).not.toContain("담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.");
            });

            it("uses the ID in the title when the client detail read fails", async () => {
                const { executor, clientService } = createTerminationExecutor(false);
                clientService.findById.mockRejectedValue(new Error("read failed"));

                await expect(executor.execute(actor, "updateClient", updatePayload)).resolves.toMatchObject({
                    requiresConfirmation: true,
                    confirmationMessage: expect.stringContaining("산모 #7의 서비스를 중단할까요?"),
                });
            });

            it("keeps the record window copy without an estimate if the preview is pending", async () => {
                const { executor, previewTermination } = createTerminationExecutor();
                previewTermination.mockResolvedValue({
                    ...estimate,
                    state: "pending",
                    editedAfterPress: false,
                    differences: [],
                });

                const result = await executor.execute(actor, "updateClient", updatePayload);

                expect(result.confirmationMessage).toContain("오늘 23:59까지");
                expect(result.confirmationMessage).not.toContain("지금 기준 예상");
            });

            it("uses the no-provider sentence when there is no record window", async () => {
                const { executor, previewTermination } = createTerminationExecutor();
                previewTermination.mockResolvedValue({ ...estimate, recordWindowClosesAt: null });

                const result = await executor.execute(actor, "updateClient", updatePayload);

                expect(result.confirmationMessage).toContain("담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.");
                expect(result.confirmationMessage).not.toContain("오늘 23:59까지");
            });

            it("uses the no-record sentence when the estimate has no submitted records", async () => {
                const { executor, previewTermination } = createTerminationExecutor();
                previewTermination.mockResolvedValue({
                    ...estimate,
                    endDate: { ...estimate.endDate, basis: "NO_RECORD" },
                    sessionCut: null,
                });

                const result = await executor.execute(actor, "updateClient", updatePayload);

                expect(result.confirmationMessage).toContain("지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.");
                expect(result.confirmationMessage).not.toContain("지금 기준 예상");
            });
        });
    });
});
