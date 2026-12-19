import { BadRequestException, ConflictException, NotFoundException, NotImplementedException } from "@nestjs/common";
import { CallInboxService } from "application/services/call-inbox.service";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { ConfirmDraftDto, ConfirmNewClientDraftDto } from "interface/dto/call-inbox.dto";
import { createHash } from "node:crypto";

describe("CallInboxService", () => {
    const prisma = {
        $transaction: jest.fn(),
        $queryRawUnsafe: jest.fn(),
        call_record: { findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
        client_draft: {
            findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(),
            update: jest.fn(), updateMany: jest.fn(),
        },
        client: { findMany: jest.fn(), findFirst: jest.fn() },
    };
    prisma.$transaction.mockImplementation(async (callback: (transaction: never) => Promise<unknown>) => callback(prisma as never));
    const clientService = { create: jest.fn(), update: jest.fn() };
    let service: CallInboxService;

    const pendingDraft = {
        id: "draft-1", branchId: "branch-1", type: "NEW_CLIENT", status: "PENDING",
        clientId: null, callRecordId: "rec-1",
        proposals: [{ field: "name", value: "김서연", evidence: "e", confidence: "high" }],
        requestSummary: "신규 문의",
        callRecord: { id: "rec-1", callerPhone: "01048217763", callerName: "김서연" },
    };

    beforeEach(() => {
        jest.resetAllMocks();
        prisma.$transaction.mockImplementation(async (callback: (transaction: never) => Promise<unknown>) => callback(prisma as never));
        prisma.client.findMany.mockResolvedValue([]);
        prisma.client_draft.update.mockResolvedValue({});
        prisma.call_record.update.mockResolvedValue({});
        service = new CallInboxService(prisma as never, clientService as never);
    });

    it("confirmNewClient: creates via ClientService, marks CONFIRMED, links call record", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });

        const result = await service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", careCenter: false, voucherClient: true, breastPump: false },
            suppressGreetingSms: false,
        });

        expect(result).toEqual({ clientId: 77 });
        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({
            name: "김서연", careCenter: false, voucherClient: true, breastPump: false,
            suppressGreetingSms: false,
        }));
        expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: "draft-1" },
            data: expect.objectContaining({ status: "CONFIRMED", clientId: 77, reviewedById: "user-1" }),
        }));
        expect(prisma.call_record.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ matchedClientId: 77 }),
        }));
    });

    const expectNoNewClientSideEffects = () => {
        expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
        expect(prisma.client_draft.update).not.toHaveBeenCalled();
        expect(prisma.call_record.update).not.toHaveBeenCalled();
        expect(clientService.create).not.toHaveBeenCalled();
    };

    it("confirmNewClient: rejects an empty or whitespace-only name before claiming the draft", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

        await expect(
            service.confirmNewClient("branch-1", "user-1", "draft-1", {
                fields: { name: "   ", careCenter: false, voucherClient: false, breastPump: false },
            }),
        ).rejects.toThrow(BadRequestException);

        expectNoNewClientSideEffects();
    });

    it.each(["careCenter", "voucherClient", "breastPump"])(
        "confirmNewClient: rejects a string boolean for %s before claiming the draft",
        async (field) => {
            prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

            await expect(
                service.confirmNewClient("branch-1", "user-1", "draft-1", {
                    fields: {
                        name: "김서연",
                        careCenter: false,
                        voucherClient: true,
                        breastPump: false,
                        [field]: "false",
                    },
                }),
            ).rejects.toThrow(BadRequestException);

            expectNoNewClientSideEffects();
        },
    );

    it.each([
        ["invalid date", { dueDate: "tomorrow" }],
        ["invalid calendar birthday", { birthday: "260231" }],
        ["invalid service status", { serviceStatus: "not-a-status" }],
        ["invalid area form", { areaId: 123 }],
        ["invalid numeric form", { duration: "7" }],
        ["malformed phone", { phone: "not-a-phone" }],
        ["invalid phone form", { phone: { value: "01012345678" } }],
        ["invalid pricing form", { fullPrice: 12345 }],
        ["unknown nested key", { unexpected: "reject-me" }],
    ])("confirmNewClient: rejects %s before any durable mutation", async (_label, invalidField) => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

        await expect(
            service.confirmNewClient("branch-1", "user-1", "draft-1", {
                fields: {
                    name: "김서연",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    ...invalidField,
                } as unknown as ConfirmNewClientDraftDto["fields"],
            } as ConfirmNewClientDraftDto),
        ).rejects.toThrow(BadRequestException);

        expectNoNewClientSideEffects();
    });

    it.each(["1905-01-01", "2005-01-01", "1958-03-03"])("confirmNewClient preserves birthday %s", async (birthday) => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });
        await expect(service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", birthday },
        })).resolves.toEqual({ clientId: 77 });
        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({ birthday }));
    });

    it("confirmNewClient: accepts explicit booleans while optional fields remain omitted", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });

        await expect(service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", voucherClient: true, breastPump: false },
        })).resolves.toEqual({ clientId: 77 });

        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({
            name: "김서연",
            careCenter: false,
            voucherClient: true,
            breastPump: false,
        }));
    });

    it("confirmNewClient: preserves false defaults when optional booleans are omitted", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });

        await expect(service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연" },
        })).resolves.toEqual({ clientId: 77 });

        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({
            careCenter: false,
            voucherClient: false,
            breastPump: false,
        }));
    });

    it("confirmNewClient: preserves an explicit nullable careCenter clear instead of applying the omitted default", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });

        await expect(service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", careCenter: null, voucherClient: true, breastPump: false },
        })).resolves.toEqual({ clientId: 77 });

        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({
            careCenter: null,
            voucherClient: true,
            breastPump: false,
        }));
    });

    it.each(["name", "voucherClient", "breastPump"])(
        "confirmNewClient: rejects an explicit null for non-nullable %s before claiming the draft",
        async (field) => {
            prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

            await expect(service.confirmNewClient("branch-1", "user-1", "draft-1", {
                fields: {
                    name: "김서연",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    [field]: null,
                },
            } as unknown as ConfirmNewClientDraftDto)).rejects.toThrow(BadRequestException);

            expectNoNewClientSideEffects();
        },
    );

    it("confirmNewClient: passes 출산일 to ClientService.create", async () => {
        // The create call maps fields one by one, so a column left out of that
        // mapping is silently dropped even when the reviewer filled it in.
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });

        await service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: {
                name: "김서연", careCenter: false, voucherClient: true, breastPump: false,
                dueDate: "2026-09-15", birthDate: "2026-08-05",
            },
        });

        expect(clientService.create).toHaveBeenCalledWith("branch-1", expect.objectContaining({
            dueDate: "2026-09-15",
            birthDate: "2026-08-05",
        }));
    });

    it("confirmNewClient: 409 when draft loses the PENDING->CONFIRMING race", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 0 });

        await expect(
            service.confirmNewClient("branch-1", "user-1", "draft-1", { fields: { name: "x", careCenter: false, voucherClient: false, breastPump: false } }),
        ).rejects.toMatchObject({
            status: 409,
            response: expect.objectContaining({ code: "REQUEST_NOT_PENDING" }),
        });
        expect(clientService.create).not.toHaveBeenCalled();
    });

    it("confirmNewClient: rolls the lock back to PENDING when client creation throws", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockRejectedValue(new Error("areaId invalid"));

        await expect(
            service.confirmNewClient("branch-1", "user-1", "draft-1", { fields: { name: "x", careCenter: false, voucherClient: false, breastPump: false } }),
        ).rejects.toThrow("areaId invalid");
        expect(prisma.client_draft.update).toHaveBeenCalledWith({
            where: { id: "draft-1" },
            data: { status: "PENDING", confirmingStartedAt: null },
        });
    });

    it("confirmNewClient: never rolls back to PENDING once the client was created (bookkeeping failure)", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.create.mockResolvedValue({ id: 77 });
        prisma.client_draft.update
            .mockRejectedValueOnce(new Error("db blip"))   // CONFIRMED write fails
            .mockResolvedValueOnce({});                     // re-assert succeeds

        const result = await service.confirmNewClient("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", careCenter: false, voucherClient: false, breastPump: false },
        });

        expect(result).toEqual({ clientId: 77 });
        const updateCalls = prisma.client_draft.update.mock.calls;
        expect(updateCalls.some(([args]: [{ data: { status?: string } }]) => args.data.status === "PENDING")).toBe(false);
        expect(updateCalls[updateCalls.length - 1]![0].data).toEqual(
            expect.objectContaining({ status: "CONFIRMED", clientId: 77 }),
        );
    });

    it("confirmNewClient: 404 for a draft in another branch", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(null);
        const rejection = service.confirmNewClient("branch-2", "user-1", "draft-1", { fields: { name: "x", careCenter: false, voucherClient: false, breastPump: false } });
        await expect(rejection).rejects.toBeInstanceOf(NotFoundException);
        await expect(rejection).rejects.toMatchObject({
            status: 404,
            response: expect.objectContaining({ code: "RESOURCE_NOT_FOUND" }),
        });
    });

    it("confirmNewClient: 501 for CLIENT_UPDATE drafts (Phase 2)", async () => {
        prisma.client_draft.findFirst.mockResolvedValue({ ...pendingDraft, type: "CLIENT_UPDATE" });
        await expect(
            service.confirmNewClient("branch-1", "user-1", "draft-1", { fields: { name: "x", careCenter: false, voucherClient: false, breastPump: false } }),
        ).rejects.toThrow(NotImplementedException);
    });

    // ── confirmClientUpdate / confirm dispatch ────────────────────────────────

    const clientUpdateDraft = {
        ...pendingDraft,
        type: "CLIENT_UPDATE",
        clientId: 142,
    };

    describe("client update termination", () => {
        let status: string;

        beforeEach(() => {
            status = "PENDING";
            prisma.client.findFirst.mockResolvedValue({ serviceStatus: "active" });
            prisma.client_draft.findFirst.mockImplementation(async () => ({ ...clientUpdateDraft, status }));
            prisma.client_draft.updateMany.mockImplementation(async ({ data }) => {
                status = data.status;
                return { count: 1 };
            });
            prisma.client_draft.update.mockImplementation(async ({ data }) => {
                status = data.status;
                return {};
            });
            clientService.update.mockResolvedValue({});
        });

        it("applies a confirmed termination alone with the reviewer as actor", async () => {
            await expect(service.confirm("branch-1", "user-1", "draft-1", {
                changes: { serviceStatus: "terminated", ignored: "outside the allowlist" },
                confirmTermination: true,
                expectedClientId: 142,
            })).resolves.toEqual({ clientId: 142 });

            expect(prisma.client.findFirst).toHaveBeenCalledWith({
                where: { id: 142, branchId: "branch-1", deletedAt: null },
                select: { serviceStatus: true },
            });
            expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, {
                serviceStatus: "terminated",
                confirmTermination: true,
                actorUserId: "user-1",
            });
            expect(status).toBe("CONFIRMED");
        });

        it.each([
            [{ changes: { serviceStatus: "terminated" }, expectedClientId: 141 }, "termination_requires_confirmation"],
            [{
                changes: { serviceStatus: "terminated", startDate: "2026-06-23" },
                confirmTermination: true,
            }, "termination_with_other_edits"],
        ])("refuses %j while leaving the draft PENDING", async (dto, reason) => {
            await expect(service.confirm("branch-1", "user-1", "draft-1", dto)).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({ code: "REQUEST_CONFLICT", reason }),
            });
            expect(status).toBe("PENDING");
            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(prisma.client_draft.update).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it.each([
            ["the confirmation omits the target", 142, "active", { changes: { serviceStatus: "terminated" }, confirmTermination: true }],
            ["the draft is linked to a different active client", 143, "active", { changes: { serviceStatus: "terminated" }, confirmTermination: true, expectedClientId: 142 }],
            ["the draft is linked to a different already-terminated client", 143, "terminated", { changes: { serviceStatus: "terminated" }, confirmTermination: true, expectedClientId: 142 }],
            ["an ordinary update supplies a different target", 143, "active", { changes: { name: "QA-고객" }, expectedClientId: 142 }],
            ["the draft was unlinked", null, "active", { changes: { serviceStatus: "terminated" }, confirmTermination: true, expectedClientId: 142 }],
        ])("refuses before claiming when %s", async (_scenario, clientId, serviceStatus, dto) => {
            prisma.client_draft.findFirst.mockResolvedValue({ ...clientUpdateDraft, clientId, status });
            prisma.client.findFirst.mockResolvedValue({ serviceStatus });

            await expect(service.confirm("branch-1", "user-1", "draft-1", dto)).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({ code: "REQUEST_CONFLICT", reason: "termination_target_changed" }),
            });
            expect(status).toBe("PENDING");
            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(prisma.client_draft.update).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("refuses a re-link between target validation and the atomic claim", async () => {
            const relinked = { ...clientUpdateDraft, clientId: 143, status };
            prisma.client_draft.updateMany.mockImplementationOnce(async ({ where, data }) => {
                prisma.client_draft.findFirst.mockResolvedValueOnce(relinked);
                if (where.clientId !== undefined && where.clientId !== relinked.clientId) {
                    return { count: 0 };
                }
                status = data.status;
                return { count: 1 };
            });

            await expect(service.confirm("branch-1", "user-1", "draft-1", {
                changes: { serviceStatus: "terminated" }, confirmTermination: true, expectedClientId: 142,
            })).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({ code: "REQUEST_CONFLICT", reason: "termination_target_changed" }),
            });
            expect(prisma.client_draft.updateMany).toHaveBeenCalledWith({
                where: { id: "draft-1", status: "PENDING", clientId: 142 },
                data: { status: "CONFIRMING", confirmingStartedAt: expect.any(Date) },
            });
            expect(prisma.client_draft.findFirst).toHaveBeenCalledTimes(2);
            expect(status).toBe("PENDING");
            expect(prisma.client_draft.update).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("keeps REQUEST_NOT_PENDING when another operation wins the claim", async () => {
            prisma.client_draft.updateMany.mockImplementationOnce(async () => {
                status = "CONFIRMING";
                return { count: 0 };
            });

            await expect(service.confirm("branch-1", "user-1", "draft-1", {
                changes: { serviceStatus: "terminated" }, confirmTermination: true, expectedClientId: 142,
            })).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({ code: "REQUEST_NOT_PENDING" }),
            });
            expect(prisma.client_draft.findFirst).toHaveBeenCalledTimes(2);
            expect(prisma.client_draft.update).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("keeps ordinary update arguments when the client is already terminated", async () => {
            prisma.client.findFirst.mockResolvedValue({ serviceStatus: "terminated" });
            const changes = { serviceStatus: "terminated", phone: "01012345678" };

            await expect(service.confirm("branch-1", "user-1", "draft-1", { changes }))
                .resolves.toEqual({ clientId: 142 });

            expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, changes);
            expect(status).toBe("CONFIRMED");
        });
    });

    it("validates the termination flag as a boolean through the global pipe", async () => {
        const pipe = new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
        const metadata = { type: "body", metatype: ConfirmDraftDto } as const;
        const changes = { serviceStatus: "terminated" };

        await expect(pipe.transform({ changes, confirmTermination: true }, metadata))
            .resolves.toMatchObject({ changes, confirmTermination: true });
        await expect(pipe.transform({ changes, confirmTermination: "true" }, metadata))
            .rejects.toBeInstanceOf(BadRequestException);
    });

    it("validates the expected client ID as a positive integer through the global pipe", async () => {
        const pipe = new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
        const metadata = { type: "body", metatype: ConfirmDraftDto } as const;
        const changes = { serviceStatus: "terminated" };

        await expect(pipe.transform({ changes, expectedClientId: 142 }, metadata))
            .resolves.toMatchObject({ changes, expectedClientId: 142 });
        for (const expectedClientId of [0, 1.5, "142"]) {
            await expect(pipe.transform({ changes, expectedClientId }, metadata))
                .rejects.toBeInstanceOf(BadRequestException);
        }
    });

    it("confirmClientUpdate: applies allowlisted changes via ClientService.update and marks CONFIRMED", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockResolvedValue({});
        prisma.client_draft.update.mockResolvedValue({});

        const result = await service.confirm("branch-1", "user-1", "draft-1", {
            changes: { startDate: "2026-06-23", serviceStatus: "replacement_requested", hairColor: "x" },
        });

        expect(result).toEqual({ clientId: 142 });
        expect(prisma.client_draft.updateMany).toHaveBeenCalledWith({
            where: { id: "draft-1", status: "PENDING" },
            data: { status: "CONFIRMING", confirmingStartedAt: expect.any(Date) },
        });
        // hairColor must be dropped (not in PROPOSAL_FIELDS)
        expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, {
            startDate: "2026-06-23",
            serviceStatus: "replacement_requested",
        });
        expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: "draft-1" },
            data: expect.objectContaining({ status: "CONFIRMED", reviewedById: "user-1" }),
        }));
    });

    it("confirmClientUpdate: carries 출산일 through the allowlist", async () => {
        // A "아기 낳았어요" call is the one that fills birthDate in. It reaches
        // the client only if PROPOSAL_FIELDS lists it — that set is both what
        // the extraction may propose and what a confirm is filtered against.
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockResolvedValue({});
        prisma.client_draft.update.mockResolvedValue({});

        await service.confirm("branch-1", "user-1", "draft-1", {
            changes: { birthDate: "2026-08-05" },
        });

        expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, {
            birthDate: "2026-08-05",
        });
    });

    it("confirmClientUpdate: omission preserves the target field while explicit null clears it", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockResolvedValue({});
        prisma.client_draft.update.mockResolvedValue({});

        await service.confirm("branch-1", "user-1", "draft-1", {
            changes: { name: "새 이름" },
        });
        expect(clientService.update).toHaveBeenNthCalledWith(1, "branch-1", 142, { name: "새 이름" });

        jest.clearAllMocks();
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockResolvedValue({});
        prisma.client_draft.update.mockResolvedValue({});

        await service.confirm("branch-1", "user-1", "draft-1", {
            changes: { birthDate: null },
        });
        expect(clientService.update).toHaveBeenNthCalledWith(1, "branch-1", 142, { birthDate: null });
    });

    it.each(["name", "voucherClient", "breastPump"])(
        "confirmClientUpdate: rejects an explicit null for non-nullable %s before claiming",
        async (field) => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

            await expect(service.confirm("branch-1", "user-1", "draft-1", {
                changes: { [field]: null },
            })).rejects.toThrow(BadRequestException);

            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(prisma.client_draft.update).not.toHaveBeenCalled();
            expect(prisma.call_record.update).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        },
    );

    it("confirmClientUpdate: 409 when no client linked — clientId check happens BEFORE lock", async () => {
        const unlinkeddraft = { ...clientUpdateDraft, clientId: null };
        prisma.client_draft.findFirst.mockResolvedValue(unlinkeddraft);

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }),
        ).rejects.toMatchObject({
            status: 409,
            response: expect.objectContaining({
                code: "CLIENT_ASSIGNMENT_REQUIRED",
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
            }),
        });
        expect(clientService.update).not.toHaveBeenCalled();
        expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
    });

    it("confirmClientUpdate: 400 when changes empty after allowlist filtering", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", { changes: { hairColor: "blonde" } }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
        expect(clientService.update).not.toHaveBeenCalled();
    });

    it("confirmClientUpdate: rejects a malformed phone before claiming the draft", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

        await expect(service.confirm("branch-1", "user-1", "draft-1", {
            changes: { phone: "not-a-phone" },
        })).rejects.toThrow(BadRequestException);
        expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
        expect(prisma.client_draft.update).not.toHaveBeenCalled();
        expect(clientService.update).not.toHaveBeenCalled();
    });

    it("confirmClientUpdate: 409 when draft loses the PENDING->CONFIRMING race", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 0 });

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", { changes: { startDate: "2026-06-23" } }),
        ).rejects.toMatchObject({
            status: 409,
            response: expect.objectContaining({
                code: "REQUEST_NOT_PENDING",
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
            }),
        });
        expect(clientService.update).not.toHaveBeenCalled();
    });

    it("confirmClientUpdate: rolls back to PENDING when ClientService.update throws", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockRejectedValue(new Error("serviceStatus invalid"));

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", { changes: { startDate: "2026-06-23" } }),
        ).rejects.toThrow("serviceStatus invalid");
        expect(prisma.client_draft.update).toHaveBeenCalledWith({
            where: { id: "draft-1" },
            data: { status: "PENDING", confirmingStartedAt: null },
        });
    });

    it("confirmClientUpdate: stays CONFIRMED-path when bookkeeping fails after successful update", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
        clientService.update.mockResolvedValue({});
        prisma.client_draft.update
            .mockRejectedValueOnce(new Error("db blip"))  // CONFIRMED write fails
            .mockResolvedValueOnce({});                    // re-assert succeeds

        const result = await service.confirm("branch-1", "user-1", "draft-1", {
            changes: { startDate: "2026-06-23" },
        });

        expect(result).toEqual({ clientId: 142 });
        const updateCalls = prisma.client_draft.update.mock.calls;
        expect(updateCalls.some(([args]: [{ data: { status?: string } }]) => args.data.status === "PENDING")).toBe(false);
        expect(updateCalls[updateCalls.length - 1]![0].data).toEqual(
            expect.objectContaining({ status: "CONFIRMED" }),
        );
    });

    describe("confirmApprovedTarget CLIENT_UPDATE preparation", () => {
        const expectedVersion = () => createHash("sha256").update(JSON.stringify(clientUpdateDraft)).digest("hex");

        it("rejects a null client linkage before claiming the draft", async () => {
            const draft = { ...clientUpdateDraft, clientId: null };
            prisma.client_draft.findFirst.mockResolvedValue(draft);

            const rejection = service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }, createHash("sha256").update(JSON.stringify(draft)).digest("hex"));
            await expect(rejection).rejects.toBeInstanceOf(ConflictException);
            await expect(rejection).rejects.toMatchObject({
                response: expect.objectContaining({ code: "CLIENT_ASSIGNMENT_REQUIRED" }),
            });

            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("rejects unsupported-only changes before claiming the draft", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { hairColor: "blonde" },
            }, expectedVersion())).rejects.toThrow(BadRequestException);

            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it.each(["name", "voucherClient", "breastPump"])(
            "rejects a null non-nullable %s before the approved-target lock",
            async (field) => {
                prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
                prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

                await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                    changes: { [field]: null },
                }, expectedVersion())).rejects.toThrow(BadRequestException);

                expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
                expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
                expect(clientService.update).not.toHaveBeenCalled();
            },
        );

        it("rejects an unknown draft type before claiming the draft", async () => {
            const draft = { ...clientUpdateDraft, type: "UNSUPPORTED" };
            prisma.client_draft.findFirst.mockResolvedValue(draft);

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }, createHash("sha256").update(JSON.stringify(draft)).digest("hex"))).rejects.toMatchObject({
                status: 400,
                response: expect.objectContaining({
                    code: "VALIDATION_FAILED",
                    errors: [expect.objectContaining({ pointer: "/type", code: "INVALID_VALUE" })],
                }),
            });

            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("rejects a target-version mismatch before claiming the draft", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }, "stale-version")).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({
                    code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                }),
            });

            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("validates, claims, and confirms the prepared changes", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
            clientService.update.mockResolvedValue({});

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23", hairColor: "ignored" },
            }, expectedVersion())).resolves.toEqual({ clientId: 142 });

            expect(prisma.client_draft.updateMany).toHaveBeenCalledWith({
                where: { id: "draft-1", branchId: "branch-1", status: "PENDING" },
                data: { status: "CONFIRMING", confirmingStartedAt: expect.any(Date) },
            });
            expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, { startDate: "2026-06-23" });
            expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: "draft-1" },
                data: expect.objectContaining({ status: "CONFIRMED", reviewedById: "user-1" }),
            }));
        });

        it("applies an approved, confirmed termination with the reviewer as actor", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
            prisma.client.findFirst.mockResolvedValue({ serviceStatus: "active" });

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { serviceStatus: "terminated" },
                confirmTermination: true,
            }, expectedVersion())).resolves.toEqual({ clientId: 142 });

            expect(clientService.update).toHaveBeenCalledWith("branch-1", 142, {
                serviceStatus: "terminated",
                confirmTermination: true,
                actorUserId: "user-1",
            });
            expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: "CONFIRMED", reviewedById: "user-1" }),
            }));
        });

        it("refuses an approved termination without the flag before locking or claiming", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client.findFirst.mockResolvedValue({ serviceStatus: "active" });

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { serviceStatus: "terminated" },
            }, expectedVersion())).rejects.toMatchObject({
                status: 409,
                response: expect.objectContaining({ code: "REQUEST_CONFLICT", reason: "termination_requires_confirmation" }),
            });
            expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
            expect(prisma.client_draft.updateMany).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });

        it("rolls a claimed draft back to PENDING when the client update fails", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
            clientService.update.mockRejectedValue(new Error("client update failed"));

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }, expectedVersion())).rejects.toThrow("client update failed");

            expect(prisma.client_draft.update).toHaveBeenCalledWith({
                where: { id: "draft-1" },
                data: { status: "PENDING", confirmingStartedAt: null },
            });
        });

        it("contains bookkeeping failure after an approved client update", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
            clientService.update.mockResolvedValue({});
            prisma.client_draft.update
                .mockRejectedValueOnce(new Error("db blip"))
                .mockResolvedValueOnce({});

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                changes: { startDate: "2026-06-23" },
            }, expectedVersion())).resolves.toEqual({ clientId: 142 });

            const updateCalls = prisma.client_draft.update.mock.calls;
            expect(updateCalls.some(([args]: [{ data: { status?: string } }]) => args.data.status === "PENDING")).toBe(false);
            expect(updateCalls[updateCalls.length - 1]![0].data).toEqual(
                expect.objectContaining({ status: "CONFIRMED", confirmingStartedAt: null }),
            );
        });
    });

    describe("confirmApprovedTarget NEW_CLIENT validation", () => {
        const expectedVersion = () => createHash("sha256").update(JSON.stringify(pendingDraft)).digest("hex");

        it("rejects malformed fields before claiming the approved draft", async () => {
            prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
            prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });
            clientService.create.mockResolvedValue({ id: 77 });

            await expect(service.confirmApprovedTarget("branch-1", "user-1", "draft-1", {
                fields: { name: "김서연", voucherClient: "false" },
            } as unknown as ConfirmDraftDto, expectedVersion())).rejects.toThrow(BadRequestException);

            expectNoNewClientSideEffects();
            expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
        });
    });

    it("confirm dispatch: NEW_CLIENT without fields → 400", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", { changes: { startDate: "2026-06-23" } }),
        ).rejects.toThrow(BadRequestException);
    });

    it("confirm dispatch: malformed NEW_CLIENT fields are rejected before claiming the draft", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

        await expect(service.confirm("branch-1", "user-1", "draft-1", {
            fields: { name: "김서연", careCenter: "false" },
        } as unknown as ConfirmDraftDto)).rejects.toThrow(BadRequestException);

        expectNoNewClientSideEffects();
    });

    it("confirm dispatch: CLIENT_UPDATE without changes → 400", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(clientUpdateDraft);

        await expect(
            service.confirm("branch-1", "user-1", "draft-1", { fields: { name: "x", careCenter: false, voucherClient: false, breastPump: false } }),
        ).rejects.toThrow(BadRequestException);
    });

    it("discard: PENDING → DISCARDED with reason; 409 when already reviewed", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);
        prisma.client_draft.updateMany.mockResolvedValue({ count: 1 });

        await service.discard("branch-1", "user-1", "draft-1", "오인식");
        expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: "DISCARDED", discardReason: "오인식", reviewedById: "user-1" }),
        }));

        prisma.client_draft.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.discard("branch-1", "user-1", "draft-1", undefined)).rejects.toThrow(ConflictException);
    });

    it("listDrafts: computes hasLowConfidence, possibleDuplicate and phoneMatchesExistingClient", async () => {
        const rowBase = {
            ...pendingDraft,
            client: null,
            createdAt: new Date("2026-06-10T05:10:00Z"),
            callRecord: { id: "rec-1", callerPhone: "01048217763", callerName: "김서연", recordedAt: null },
        };
        prisma.client_draft.findMany.mockResolvedValue([
            { ...rowBase, proposals: [{ field: "address", value: "부평구", evidence: "e", confidence: "low" }] },
            {
                ...rowBase, id: "draft-2", callRecordId: "rec-2",
                callRecord: { id: "rec-2", callerPhone: "01048217763", callerName: "김서연", recordedAt: null },
            },
        ]);
        prisma.client_draft.count.mockResolvedValue(2);
        prisma.client.findMany.mockResolvedValue([{ id: 9, phone: "010-4821-7763" }]);

        const result = await service.listDrafts("branch-1", "PENDING", 1, 20);

        expect(result.data[0]!.hasLowConfidence).toBe(true);
        expect(result.data[0]!.possibleDuplicate).toBe(true);
        expect(result.data[0]!.phoneMatchesExistingClient).toBe(true);
        expect(result.total).toBe(2);
        expect(result.totalPages).toBe(1);
    });

    it("patchDraftApprovedTarget mutates only when the locked draft still matches", async () => {
        const draft = {
            id: "draft-atomic",
            branchId: "branch-1",
            status: "PENDING",
            proposals: [],
            updatedAt: new Date("2026-08-04T00:00:00.000Z"),
        };
        prisma.client_draft.findFirst.mockResolvedValue(draft);
        prisma.client_draft.update.mockResolvedValue({});
        const expected = createHash("sha256").update(JSON.stringify(draft)).digest("hex");

        await service.patchDraftApprovedTarget("branch-1", "draft-atomic", { proposals: [] }, expected);

        expect(prisma.client_draft.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: "draft-atomic" },
            data: { proposals: [] },
        }));
    });

    it("patchDraftApprovedTarget rejects an interleaved target change before any mutation", async () => {
        const original = {
            id: "draft-race",
            branchId: "branch-1",
            status: "PENDING",
            proposals: [],
            updatedAt: new Date("2026-08-04T00:00:00.000Z"),
        };
        const changed = { ...original, proposals: [{ field: "name", value: "changed" }] };
        prisma.client_draft.findFirst.mockResolvedValue(changed);
        const expected = createHash("sha256").update(JSON.stringify(original)).digest("hex");

        await expect(service.patchDraftApprovedTarget("branch-1", "draft-race", { proposals: [] }, expected))
            .rejects.toThrow(ConflictException);
        expect(prisma.client_draft.update).not.toHaveBeenCalled();
    });

    it("patchDraft rejects malformed phone proposals with a registered validation body", async () => {
        prisma.client_draft.findFirst.mockResolvedValue(pendingDraft);

        const rejection = service.patchDraft("branch-1", "draft-1", {
            proposals: [{ field: "phone", value: "not-a-phone", evidence: "e", confidence: "high" }],
        });
        await expect(rejection).rejects.toBeInstanceOf(BadRequestException);
        await expect(rejection).rejects.toMatchObject({
            status: 400,
            response: expect.objectContaining({
                code: "VALIDATION_FAILED",
                errors: [expect.objectContaining({
                    pointer: "/proposals",
                    code: "INVALID_FORMAT",
                })],
            }),
        });

        expect(prisma.client_draft.update).not.toHaveBeenCalled();
        expect(prisma.client.findFirst).not.toHaveBeenCalled();
    });
});
