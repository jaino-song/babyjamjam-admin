import type { Prisma } from "@prisma/client";
import { persistClientAllocation } from "application/services/client-allocation.service";

describe("client-allocation bundle rights loss", () => {
    it("retires only the displaced assignment generation and preserves the sibling's credential", async () => {
        const scope = { branchId: "branch", clientId: 1 };
        const scheduleId = 2;
        const primary = { id: "primary-slot", slot: 0 as const, employeeId: 3 };
        const secondary = { id: "secondary-slot", slot: 1 as const, employeeId: 4 };
        const owner = (babyId: string, id: string) => ({
            id, babyId, teamSlotId: primary.id, employeeId: primary.employeeId,
            activeOwner: true, version: 2, employee: { deletedAt: null, phone: null },
        });
        const moved = owner("first", "former-first-owner");
        const sibling = owner("second", "continuing-second-owner");
        const members = [
            { bundleId: "bundle-id", babyId: moved.babyId, employeeId: moved.employeeId, assignmentVersion: moved.version, revokedAt: null as Date | null },
            { bundleId: "bundle-id", babyId: sibling.babyId, employeeId: sibling.employeeId, assignmentVersion: sibling.version, revokedAt: null as Date | null },
        ];
        const matchingMembers = ({ where }: {
            where: { OR: Array<Pick<typeof members[number], "babyId" | "employeeId" | "assignmentVersion">> };
        }) => members.filter(member => !member.revokedAt && where.OR.some(target =>
            member.babyId === target.babyId && member.employeeId === target.employeeId && member.assignmentVersion === target.assignmentVersion));
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            client: { updateMany: jest.fn() },
            service_record_baby_assignment: {
                findMany: jest.fn().mockResolvedValueOnce([moved, sibling]).mockResolvedValueOnce([moved, sibling])
                    .mockResolvedValueOnce([{ ...moved, employeeId: 4 }, sibling]),
                updateMany: jest.fn(),
                createMany: jest.fn(),
            },
            service_record_team_slot: { findMany: jest.fn().mockResolvedValue([primary, secondary]) },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_token: { updateMany: jest.fn() },
            service_record_link_bundle_member: {
                findMany: jest.fn(async input => matchingMembers(input)),
                updateMany: jest.fn(async input => {
                    const affected = matchingMembers(input);
                    for (const member of affected) member.revokedAt = input.data.revokedAt;
                    return { count: affected.length };
                }),
            },
            service_record_link_bundle: {
                updateMany: jest.fn(async ({ where }) => {
                    const affected = where.id.in.includes("bundle-id") && members.every(member => member.revokedAt);
                    return { count: affected ? 1 : 0 };
                }),
            },
        };

        await persistClientAllocation(tx as unknown as Prisma.TransactionClient, scope, {
            fetalType: "TWINS", providers: [primary, secondary], retired: [], unchanged: false,
            assignments: [
                { babyId: moved.babyId, ordinal: 1, providerSlot: 1 },
                { babyId: sibling.babyId, ordinal: 2, providerSlot: 0 },
            ],
        }, scheduleId);

        expect(members[0]?.revokedAt).toBeInstanceOf(Date);
        expect(members[1]?.revokedAt).toBeNull();
        await expect(tx.service_record_link_bundle.updateMany.mock.results[0]?.value).resolves.toEqual({ count: 0 });
        expect(tx.service_record_baby_assignment.createMany).toHaveBeenCalledWith({
            data: [{ ...scope, scheduleId, babyId: moved.babyId, teamSlotId: secondary.id, employeeId: 4, version: 3 }],
        });
    });
});
