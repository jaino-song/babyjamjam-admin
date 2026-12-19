import type { Prisma } from "@prisma/client";
import { chooseSessionCutCount, readClientCaseSessionCounts, reconcileClientSessionCut } from "application/services/client-session-cut";
import { clientCodeOnlyProblemBody } from "application/usecases/client/client-write-validation";

import { buildTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import { TODAY_SESSION_CUT_RULE, type SessionCutRule } from "domain/services/client-session-cut";
import {
    CLIENT_TERMINATION_SETTLED_ACTION, CLIENT_TERMINATION_SKIPPED_ACTION,
} from "infrastructure/database/utils/client-termination-latch";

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
                serviceStatus: true,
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

const tenSessions = { ...uncut, duration: 10, fullPrice: "2848000", grant: "2614000", actualPrice: "234000" };
const pressedAt = new Date("2026-12-10T07:00:00Z");
const caseA = { id: "A", babyId: "first-baby", active: true, locked: true };
const caseB = { id: "B", babyId: "second-baby", active: true, locked: true };
type RecordCase = Omit<typeof caseA, "babyId"> & { babyId: string | null };

function terminationDb({
    beforeEnd = "2026-12-14", end = beforeEnd, serviceStatus = "terminated",
    marker = "open", pricing = tenSessions, cases = [], after = [],
}: {
    beforeEnd?: string;
    end?: string;
    serviceStatus?: string;
    marker?: "open" | "settled" | "skipped" | "missing" | "invalid";
    pricing?: typeof uncut;
    cases?: RecordCase[];
    after?: Array<[string, number | null]>;
} = {}) {
    const clientRow = {
        ...pricing, serviceStatus, startDate: new Date("2026-12-01"), endDate: new Date(end),
    };
    const requested = {
        id: "request-1", createdAt: pressedAt, actorUserId: null,
        beforePayload: {
            snapshot: buildTerminationSnapshot({ ...clientRow, endDate: new Date(beforeEnd) }, []), cases: [],
        },
        afterPayload: {
            terminatedAt: pressedAt.toISOString(), closesAt: "2026-12-10T15:00:00.000Z",
            window: null, stampedScheduleIds: [],
        },
    };
    const { client, service_record_case } = mockDb(after);
    client.findFirst.mockResolvedValue(clientRow);
    service_record_case.findMany.mockImplementation(async (args: Prisma.service_record_caseFindManyArgs) => {
        if (args.select?.requiredSessionCount) return after.map(([id, requiredSessionCount]) => ({ id, requiredSessionCount }));
        const filter = args.where;
        return cases
            .filter((row) => (!filter?.days?.some?.locked || row.locked)
                && (!filter?.OR || row.babyId === null || row.active))
            .map(({ id }) => ({ id }));
    });
    const resolution = marker === "settled" || marker === "skipped" ? {
        id: "resolution-1", createdAt: new Date(requested.afterPayload.closesAt),
        action: marker === "settled" ? CLIENT_TERMINATION_SETTLED_ACTION : CLIENT_TERMINATION_SKIPPED_ACTION,
        reason: null, beforePayload: null, afterPayload: null,
    } : null;
    const admin_audit_event = { findFirst: jest.fn()
        .mockResolvedValueOnce(marker === "missing" ? null : marker === "invalid" ? { ...requested, beforePayload: null } : requested)
        .mockResolvedValueOnce(resolution) };
    const employee_schedule = { findMany: jest.fn().mockResolvedValue([]) };
    const mocks = { client, service_record_case, admin_audit_event, employee_schedule };
    return { db: mocks as unknown as Prisma.TransactionClient, ...mocks };
}

describe("reconcileClientSessionCut for termination markers", () => {
    it("T1 holds the cut while the open marker still matches the snapshot", async () => {
        const { db, client } = terminationDb({ after: [["A", 7]] });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10]]))).resolves.toBe(false);
        expect(client.updateMany).not.toHaveBeenCalled();
    });

    it("T2 uses the lowest lowered count when the stored end date differs from the open marker", async () => {
        const { db, client } = terminationDb({ beforeEnd: "2026-12-14", end: "2026-12-09", after: [["A", 8], ["B", 7]] });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10], ["B", 9]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: expect.objectContaining({ duration: 7 }) });
    });

    it("T3a keeps the client at 8 when the other recorded twin drops to 5", async () => {
        const { db, client, service_record_case } = terminationDb({
            marker: "settled", pricing: { ...tenSessions, duration: 8 }, cases: [caseA, caseB], after: [["A", 8], ["B", 5]],
        });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 8], ["B", 6]]))).resolves.toBe(false);
        expect(client.updateMany).not.toHaveBeenCalled();
        expect(service_record_case.findMany).toHaveBeenLastCalledWith({
            where: {
                ...scope, days: { some: { branchId: scope.branchId, locked: true } },
                OR: [{ babyId: null }, { baby: { is: { ...scope, active: true } } }],
            },
            select: { id: true },
        });
    });

    it("T3b prorates the client from 10 to the largest recorded count of 8", async () => {
        const { db, client } = terminationDb({ marker: "settled", cases: [caseA, caseB], after: [["A", 8], ["B", 6]] });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10], ["B", 6]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({
            where, data: {
                duration: 8, fullPrice: "2278400", grant: "2091200", actualPrice: "187200",
                originalDuration: 10, originalFullPrice: "2848000", originalGrant: "2614000", originalActualPrice: "234000",
            },
        });
    });

    it("T4b picks the unchanged recorded count of 6 over the lowered unrecorded count of 7", async () => {
        const { db, client } = terminationDb({
            marker: "settled", pricing: { ...tenSessions, duration: 8 },
            cases: [{ ...caseA, babyId: null }, { ...caseB, locked: false }], after: [["A", 6], ["B", 7]],
        });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 6], ["B", 8]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: expect.objectContaining({ duration: 6 }) });
    });

    it("T4 uses the lowest lowered count after a NO_RECORD settlement", async () => {
        const { db, client } = terminationDb({
            marker: "settled", cases: [{ ...caseA, locked: false }], after: [["A", 7]],
        });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({
            where, data: {
                duration: 7, fullPrice: "1993600", grant: "1829800", actualPrice: "163800",
                originalDuration: 10, originalFullPrice: "2848000", originalGrant: "2614000", originalActualPrice: "234000",
            },
        });
    });

    it("T5 excludes the retired baby with the largest recorded count", async () => {
        const { db, client } = terminationDb({
            marker: "settled", cases: [{ ...caseA, active: false }, caseB], after: [["A", 9], ["B", 6]],
        });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10], ["B", 6]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: expect.objectContaining({ duration: 6 }) });
    });

    it.each([
        ["T6", "missing"], ["T8", "skipped"], ["T9", "invalid"],
    ] as const)("%s uses the ordinary cut for a %s marker", async (_id, marker) => {
        const { db, client } = terminationDb({ marker, after: [["A", 7]] });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10]]))).resolves.toBe(true);
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: expect.objectContaining({ duration: 7 }) });
    });

    it("T7 uses the ordinary cut without reading any marker for an active client", async () => {
        const { db, admin_audit_event, client } = terminationDb({ serviceStatus: "active", after: [["A", 7]] });
        await expect(reconcileClientSessionCut(db, scope, new Map([["A", 10]]))).resolves.toBe(true);
        expect(admin_audit_event.findFirst).not.toHaveBeenCalled();
        expect(client.updateMany).toHaveBeenCalledWith({ where, data: expect.objectContaining({ duration: 7 }) });
    });
});

describe("chooseSessionCutCount", () => {
    const stored = new Map<string, number | null>([["A", 10], ["B", 8], ["C", null]]);
    const lowered = new Map<string, number | null>([["A", 9], ["B", 5], ["C", 3], ["D", null]]);
    const settled: SessionCutRule = { kind: "settled", recordedCaseIds: new Set(["A", "B"]) };
    it.each([
        { name: "no lowering", after: stored, rule: settled, expected: null },
        { name: "hold", after: lowered, rule: { kind: "hold" }, expected: null },
        { name: "today", after: lowered, rule: TODAY_SESSION_CUT_RULE, expected: 5 },
        { name: "settled with recorded counts", after: lowered, rule: settled, expected: 9 },
        {
            name: "settled with only absent or null recorded counts", after: lowered,
            rule: { kind: "settled", recordedCaseIds: new Set(["D", "missing"]) }, expected: 5,
        },
    ] satisfies Array<{ name: string; after: typeof stored; rule: SessionCutRule; expected: number | null }>)(
        "chooses the count for $name", ({ after, rule, expected }) => {
            expect(chooseSessionCutCount(stored, after, rule)).toBe(expected);
        },
    );
});
