import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { PrismaService } from "infrastructure/database/prisma.service";

const createMockPrisma = () => ({
    $executeRaw: jest.fn().mockResolvedValue(0),
    branch: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
    },
});

describe("MessageSenderApprovalService", () => {
    let service: MessageSenderApprovalService;
    let prisma: ReturnType<typeof createMockPrisma>;

    beforeEach(() => {
        prisma = createMockPrisma();
        service = new MessageSenderApprovalService(prisma as unknown as PrismaService);
    });

    describe("canRequest", () => {
        it.each(["owner", "admin", "manager", "user"])(
            "should allow %s to request sender approval",
            (branchRole) => {
                expect(service.canRequest(branchRole)).toBe(true);
            },
        );

        it.each([undefined, null, "staff", "employee", "viewer"])(
            "should deny %s from requesting sender approval",
            (branchRole) => {
                expect(service.canRequest(branchRole)).toBe(false);
            },
        );
    });

    describe("requestApproval", () => {
        it("should move the branch to pending when the requester is allowed", async () => {
            const requestedAt = new Date("2026-06-05T00:00:00.000Z");
            prisma.branch.update.mockResolvedValue({
                smsSenderApprovalStatus: "pending",
                smsSenderApprovalRequestedAt: requestedAt,
                smsSenderApprovalApprovedAt: null,
            });

            const result = await service.requestApproval({
                branchId: "branch-1",
                userId: "user-1",
                branchRole: "owner",
            });

            expect(prisma.branch.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: "branch-1" },
                    data: expect.objectContaining({
                        smsSenderApprovalStatus: "pending",
                        smsSenderApprovalRequestedBy: "user-1",
                        smsSenderApprovalApprovedAt: null,
                        smsSenderApprovalApprovedBy: null,
                    }),
                }),
            );
            expect(result.approvalStatus).toBe("pending");
        });

        it("should reject a requester whose role is not allowed", async () => {
            await expect(
                service.requestApproval({
                    branchId: "branch-1",
                    userId: "user-1",
                    branchRole: "staff",
                }),
            ).rejects.toBeInstanceOf(ForbiddenException);
            expect(prisma.branch.update).not.toHaveBeenCalled();
        });

        it("role and approval denials carry ACCESS_DENIED, missing branches carry RESOURCE_NOT_FOUND", async () => {
            await expect(
                service.requestApproval({ branchId: "branch-1", userId: "user-1", branchRole: "staff" }),
            ).rejects.toMatchObject({ response: { code: "ACCESS_DENIED" } });

            prisma.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: "pending",
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            });
            await expect(service.ensureApproved("branch-1"))
                .rejects.toMatchObject({ response: { code: "ACCESS_DENIED" } });

            prisma.branch.findUnique.mockResolvedValue(null);
            await expect(service.getState("branch-1"))
                .rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });
        });

        it("persists the branch approval audit in the same transaction", async () => {
            const requestedAt = new Date("2026-06-05T00:00:00.000Z");
            const auditedPrisma = createAuditedPrisma({
                smsSenderApprovalStatus: "not_requested",
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            }, {
                smsSenderApprovalStatus: "pending",
                smsSenderApprovalRequestedAt: requestedAt,
                smsSenderApprovalApprovedAt: null,
            });
            const audit = { append: jest.fn().mockResolvedValue(undefined) };
            service = new MessageSenderApprovalService(
                auditedPrisma as unknown as PrismaService,
                audit as never,
            );

            await service.requestApproval({
                branchId: "branch-1",
                userId: "user-1",
                branchRole: "owner",
                actor: { userId: "user-1", globalRole: "owner", branchRole: "owner" },
            });

            expect(auditedPrisma.$transaction).toHaveBeenCalled();
            expect(audit.append).toHaveBeenCalledWith(
                auditedPrisma,
                expect.objectContaining({
                    action: "branch.sms_sender_approval.requested",
                    outcome: "success",
                    targetId: "branch-1",
                    actor: expect.objectContaining({ userId: "user-1" }),
                }),
            );
        });

        it("refuses an audited mutation when audit persistence fails", async () => {
            const auditedPrisma = createAuditedPrisma({
                smsSenderApprovalStatus: "not_requested",
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            }, {
                smsSenderApprovalStatus: "pending",
                smsSenderApprovalRequestedAt: new Date("2026-06-05T00:00:00.000Z"),
                smsSenderApprovalApprovedAt: null,
            });
            const audit = { append: jest.fn().mockRejectedValue(new Error("audit unavailable")) };
            service = new MessageSenderApprovalService(
                auditedPrisma as unknown as PrismaService,
                audit as never,
            );

            await expect(service.requestApproval({
                branchId: "branch-1",
                userId: "user-1",
                branchRole: "owner",
                actor: { userId: "user-1", globalRole: "owner", branchRole: "owner" },
            })).rejects.toThrow("audit unavailable");
            expect(auditedPrisma.$transaction).toHaveBeenCalled();
        });
    });

    describe("approvePendingRequest", () => {
        it("should approve a pending request", async () => {
            const requestedAt = new Date("2026-06-04T09:00:00.000Z");
            const approvedAt = new Date("2026-06-05T00:00:00.000Z");
            prisma.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: "pending",
            });
            prisma.branch.update.mockResolvedValue({
                smsSenderApprovalStatus: "approved",
                smsSenderApprovalRequestedAt: requestedAt,
                smsSenderApprovalApprovedAt: approvedAt,
            });

            const result = await service.approvePendingRequest({
                branchId: "branch-1",
                userId: "owner-1",
            });

            expect(prisma.branch.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: "branch-1" },
                    data: expect.objectContaining({
                        smsSenderApprovalStatus: "approved",
                        smsSenderApprovalApprovedBy: "owner-1",
                    }),
                }),
            );
            expect(result.approvalStatus).toBe("approved");
        });

        it("should reject approval when the branch has no pending request", async () => {
            prisma.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: "not_requested",
            });

            await expect(
                service.approvePendingRequest({
                    branchId: "branch-1",
                    userId: "owner-1",
                }),
            ).rejects.toThrow("승인 대기 중인 메시지 발송 권한 신청이 없습니다.");
            expect(prisma.branch.update).not.toHaveBeenCalled();
        });
    });

    describe("getApprovedBranchIds", () => {
        it("should return an empty set without querying when no branch ids are provided", async () => {
            const result = await service.getApprovedBranchIds([]);

            expect(result.size).toBe(0);
            expect(prisma.branch.findMany).not.toHaveBeenCalled();
        });

        it("should query unique branch ids and return only approved matches", async () => {
            prisma.branch.findMany.mockResolvedValue([{ id: "branch-1" }]);

            const result = await service.getApprovedBranchIds([
                "branch-1",
                "branch-1",
                "branch-2",
            ]);

            expect(prisma.branch.findMany).toHaveBeenCalledWith({
                where: {
                    id: { in: ["branch-1", "branch-2"] },
                    smsSenderApprovalStatus: "approved",
                },
                select: { id: true },
            });
            expect(result).toEqual(new Set(["branch-1"]));
        });
    });

    describe("getApprovedBranches", () => {
        it("should return an empty map without querying when no branch ids are provided", async () => {
            const result = await service.getApprovedBranches([]);

            expect(result.size).toBe(0);
            expect(prisma.branch.findMany).not.toHaveBeenCalled();
        });

        it("should query unique approved branch ids and return approval timestamps", async () => {
            const approvedAt = new Date("2026-06-05T00:00:00.000Z");
            prisma.branch.findMany.mockResolvedValue([
                { id: "branch-1", smsSenderApprovalApprovedAt: approvedAt },
                { id: "branch-3", smsSenderApprovalApprovedAt: null },
            ]);

            const result = await service.getApprovedBranches([
                "branch-1",
                "branch-1",
                "branch-2",
                "branch-3",
            ]);

            expect(prisma.branch.findMany).toHaveBeenCalledWith({
                where: {
                    id: { in: ["branch-1", "branch-2", "branch-3"] },
                    smsSenderApprovalStatus: "approved",
                },
                select: {
                    id: true,
                    smsSenderApprovalApprovedAt: true,
                },
            });
            expect(result).toEqual(new Map([
                ["branch-1", approvedAt],
                ["branch-3", null],
            ]));
        });
    });

    describe("isApproved", () => {
        it("should resolve true only when the branch is approved", async () => {
            prisma.branch.findMany.mockResolvedValue([{ id: "branch-1" }]);

            await expect(service.isApproved("branch-1")).resolves.toBe(true);
        });

        it("should resolve false when the branch is not approved", async () => {
            prisma.branch.findMany.mockResolvedValue([]);

            await expect(service.isApproved("branch-1")).resolves.toBe(false);
        });
    });

    describe("ensureApproved", () => {
        const savepoint = "SAVEPOINT sender_approval_read";
        const rollback = "ROLLBACK TO SAVEPOINT sender_approval_read";
        const release = "RELEASE SAVEPOINT sender_approval_read";

        function expectReadInSavepoint(transaction: ReturnType<typeof createMockPrisma>, ...cleanup: string[]) {
            expect(transaction.$executeRaw.mock.calls).toEqual(
                [savepoint, ...cleanup].map(statement => [[statement]]),
            );
            expect(transaction.branch.findUnique).toHaveBeenCalledTimes(1);
            const expectedOrder = transaction.$executeRaw.mock.invocationCallOrder.slice();
            expectedOrder.splice(1, 0, ...transaction.branch.findUnique.mock.invocationCallOrder);
            expect(expectedOrder).toEqual([...expectedOrder].sort((a, b) => a - b));
        }

        it("should resolve when the branch is approved", async () => {
            prisma.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: "approved",
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            });

            await expect(service.ensureApproved("branch-1")).resolves.toBeUndefined();
            expect(prisma.branch.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "branch-1" } }));
            expect(prisma.$executeRaw).not.toHaveBeenCalled();
        });

        it("should throw when the branch is not approved", async () => {
            prisma.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: "pending",
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            });

            await expect(service.ensureApproved("branch-1")).rejects.toBeInstanceOf(
                ForbiddenException,
            );
            await expect(service.ensureApproved("branch-1")).rejects.toMatchObject({
                status: 403, response: { code: "ACCESS_DENIED" },
            });
            expect(prisma.branch.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "branch-1" } }));
            expect(prisma.$executeRaw).not.toHaveBeenCalled();
        });

        it.each(["approved", "pending"])("uses only the transaction when sender approval is %s", async status => {
            const transaction = createMockPrisma();
            transaction.branch.findUnique.mockResolvedValue({
                smsSenderApprovalStatus: status,
                smsSenderApprovalRequestedAt: null,
                smsSenderApprovalApprovedAt: null,
            });

            const approval = service.ensureApproved("branch-1", transaction as unknown as Prisma.TransactionClient);

            if (status === "approved") {
                await expect(approval).resolves.toBeUndefined();
            } else {
                await expect(approval).rejects.toBeInstanceOf(ForbiddenException);
                await expect(approval).rejects.toMatchObject({ status: 403, response: { code: "ACCESS_DENIED" } });
            }
            expect(transaction.branch.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "branch-1" } }));
            expect(prisma.branch.findUnique).not.toHaveBeenCalled();
            expect(prisma.$executeRaw).not.toHaveBeenCalled();
            expectReadInSavepoint(transaction, release);
        });

        it("rolls back and releases the savepoint when the branch is missing", async () => {
            const transaction = createMockPrisma();
            transaction.branch.findUnique.mockResolvedValue(null);

            const approval = service.ensureApproved("branch-1", transaction as unknown as Prisma.TransactionClient);

            await expect(approval).rejects.toBeInstanceOf(NotFoundException);
            await expect(approval).rejects.toMatchObject({ status: 404, response: { code: "RESOURCE_NOT_FOUND" } });
            expectReadInSavepoint(transaction, rollback, release);
        });

        it("rolls back and releases the savepoint before rethrowing the original read error", async () => {
            const transaction = createMockPrisma();
            const readError = new Error("approval statement canceled");
            transaction.branch.findUnique.mockRejectedValue(readError);

            await expect(service.ensureApproved("branch-1", transaction as unknown as Prisma.TransactionClient))
                .rejects.toBe(readError);
            expectReadInSavepoint(transaction, rollback, release);
        });

        it("preserves the original read error when rollback fails", async () => {
            const transaction = createMockPrisma();
            const readError = new Error("approval statement canceled");
            transaction.branch.findUnique.mockRejectedValue(readError);
            transaction.$executeRaw.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error("rollback failed"));

            await expect(service.ensureApproved("branch-1", transaction as unknown as Prisma.TransactionClient))
                .rejects.toBe(readError);
            expectReadInSavepoint(transaction, rollback);
        });

        it("preserves the original read error when release after rollback fails", async () => {
            const transaction = createMockPrisma();
            const readError = new Error("approval statement canceled");
            transaction.branch.findUnique.mockRejectedValue(readError);
            transaction.$executeRaw
                .mockResolvedValueOnce(0)
                .mockResolvedValueOnce(0)
                .mockRejectedValueOnce(new Error("release failed"));

            await expect(service.ensureApproved("branch-1", transaction as unknown as Prisma.TransactionClient))
                .rejects.toBe(readError);
            expectReadInSavepoint(transaction, rollback, release);
        });
    });
});

function createAuditedPrisma(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
) {
    const prisma = {
        branch: {
            findUnique: jest.fn().mockResolvedValue(before),
            update: jest.fn().mockResolvedValue(after),
        },
        $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation(
        async (callback: (transaction: typeof prisma) => unknown) => callback(prisma),
    );
    return prisma;
}
