import type { Prisma } from "@prisma/client";
import { readClientCaseSessionCounts, reconcileClientSessionCut } from "application/services/client-session-cut";
import { clientCodeOnlyProblemBody } from "application/usecases/client/client-write-validation";

const scope = { branchId: "branch-1", clientId: 1 };
const where = { id: 1, branchId: "branch-1" };
const uncut = {
    duration: 20, fullPrice: "1000000", grant: "0", actualPrice: "1000000",
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
};
const cut = {
    duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000",
    originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
};

function mockDb(after: ReadonlyArray<readonly [string, number | null]>, client: typeof uncut | typeof cut = uncut) {
    const mocks = {
        service_record_case: {
            findMany: jest.fn().mockResolvedValue(after.map(([id, requiredSessionCount]) => ({ id, requiredSessionCount }))),
        },
        client: {
            findFirst: jest.fn().mockResolvedValue(client),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
    };
    return { db: mocks as unknown as Prisma.TransactionClient, ...mocks };
}

describe("readClientCaseSessionCounts", () => {
    it("reads the stored counts, including null, scoped to the branch and client", async () => {
        const { db, service_record_case } = mockDb([["one", 20], ["two", null]]);
        await expect(readClientCaseSessionCounts(db, scope)).resolves.toEqual(new Map([["one", 20], ["two", null]]));
        expect(service_record_case.findMany).toHaveBeenCalledWith({
            where: scope, select: { id: true, requiredSessionCount: true },
        });
    });
});

describe("reconcileClientSessionCut", () => {
    it.each([[["one"]], [["one", "two"]]])("writes one cut for lowered cases %j", async (ids) => {
        const { db, client } = mockDb(ids.map((id) => [id, 18]));
        await expect(reconcileClientSessionCut(db, scope, new Map(ids.map((id) => [id, 20])))).resolves.toBe(true);
        expect(client.findFirst).toHaveBeenCalledWith({
            where,
            select: {
                duration: true, fullPrice: true, grant: true, actualPrice: true,
                originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
            },
        });
        expect(client.updateMany).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: cut });
    });

    it.each([
        ["equal", [["one", 20]], [["one", 20]]],
        ["increased", [["one", 18]], [["one", 20]]],
        ["new", [], [["one", 19]]],
        ["previously null", [["one", null]], [["one", 18]]],
        ["now null", [["one", 20]], [["one", null]]],
        ["below the client duration with no lowering", [["one", 19]], [["one", 19]]],
    ] as const)("does not read or write the client for a count that is %s", async (_name, before, after) => {
        const { db, client } = mockDb(after);
        await expect(reconcileClientSessionCut(db, scope, new Map<string, number | null>(before))).resolves.toBe(false);
        expect(client.findFirst).not.toHaveBeenCalled();
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("uses the lowest lowered count and prorates a second cut from the originals", async () => {
        const { db, client } = mockDb([["one", 16], ["two", 17], ["three", 15]], cut);
        const before = new Map([["one", 18], ["two", 18], ["three", 15]]);
        await expect(reconcileClientSessionCut(db, scope, before)).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledTimes(1);
        expect(client.updateMany).toHaveBeenCalledWith({
            where, data: { ...cut, duration: 16, fullPrice: "800000", grant: "0", actualPrice: "800000" },
        });
    });

    it("throws the client not-found problem when the scoped write matches zero rows", async () => {
        const { db, client } = mockDb([["one", 18]]);
        client.updateMany.mockResolvedValue({ count: 0 });
        await expect(reconcileClientSessionCut(db, scope, new Map([["one", 20]]))).rejects.toMatchObject({
            response: clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."),
        });
    });
});
