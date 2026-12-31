import type { PrismaService } from "infrastructure/database/prisma.service";
import { CLIENT_TERMINATION_SETTLE_FAILED_ACTION } from "infrastructure/database/utils/client-termination-latch";
import { ClientTerminationSettleStore } from "infrastructure/database/utils/client-termination-settle.store";

it("writes one settle_failed marker per requested id across store instances", async () => {
    const scope = { branchId: "branch", clientId: 12 };
    const key = {
        action: CLIENT_TERMINATION_SETTLE_FAILED_ACTION,
        tenantId: scope.branchId, branchId: scope.branchId,
        targetType: "client", targetId: "12", correlationId: "requested",
    };
    const now = new Date("2026-12-10T15:00:00.000Z");
    const created: Array<typeof key> = [];
    const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        admin_audit_event: {
            findFirst: jest.fn(({ where }: { where: typeof key }) =>
                Promise.resolve(created.find((row) => row.correlationId === where.correlationId) ?? null)),
            create: jest.fn(({ data }: { data: typeof key }) => {
                created.push(data);
                return Promise.resolve(data);
            }),
        },
    };
    const prisma = { $transaction: jest.fn((work: (db: typeof tx) => Promise<boolean>) => work(tx)) };
    const first = new ClientTerminationSettleStore(prisma as unknown as PrismaService);
    const restarted = new ClientTerminationSettleStore(prisma as unknown as PrismaService);

    await expect(first.appendSettleFailedOnce(scope, "requested", "settlement_error", now)).resolves.toBe(true);
    await expect(restarted.appendSettleFailedOnce(scope, "requested", "settlement_error", now)).resolves.toBe(false);
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.admin_audit_event.findFirst).toHaveBeenLastCalledWith({ where: key, select: { id: true } });
    expect(tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
    expect(tx.admin_audit_event.create).toHaveBeenCalledWith({ data: {
        ...key, source: "client-termination", actorUserId: null, outcome: "settle_failed",
        reason: "settlement_error", createdAt: now, beforePayload: undefined, afterPayload: undefined,
    } });
});
