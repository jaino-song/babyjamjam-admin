import type { Prisma } from "@prisma/client";
import {
    buildTerminationSnapshot,
    compareTerminationSnapshot,
    nextTerminationMidnight,
} from "application/policies/client-termination-snapshot.policy";
import {
    appendTerminationRequestedMarker,
    appendTerminationResolutionMarker,
    CLIENT_TERMINATION_REQUESTED_ACTION,
    CLIENT_TERMINATION_SETTLED_ACTION,
    isRecordWindowOpen,
    isTerminationPending,
    parseTerminationRequestedMarker,
    readLatestTerminationState,
    readOpenTerminationMarkers,
} from "infrastructure/database/utils/client-termination-latch";

const startDate = new Date("2026-12-01");
const endDate = new Date("2026-12-14");
const terminatedAt = new Date("2026-12-10T06:00:00.000Z");
const client = {
    startDate, endDate, duration: 10,
    fullPrice: " 2,848,000원 ", grant: "002614000", actualPrice: "234000",
    originalDuration: 15, originalFullPrice: "4,272,000", originalGrant: "3,921,000", originalActualPrice: "351,000원",
};
const schedule = {
    id: 41, primaryEmployeeId: 7, secondaryEmployeeId: 12,
    recordTeamSlots: [{ employeeId: 12 }, { employeeId: 7 }, { employeeId: 9 }],
    recordBabyAssignments: [{ babyId: "baby-b", employeeId: 9 }, { babyId: "baby-a", employeeId: 12 }],
};
const before = buildTerminationSnapshot(client, [schedule]);

describe("client termination snapshot", () => {
    it("captures date-only strings, canonical won values, and ordered schedule and provider ids", () => {
        const snapshot = buildTerminationSnapshot(client, [
            { ...schedule, id: 57, recordTeamSlots: [], recordBabyAssignments: [] }, schedule,
        ]);
        expect(snapshot).toEqual({
            client: {
                startDate: "2026-12-01", endDate: "2026-12-14", duration: 10, fullPrice: "2848000",
                grant: "2614000", actualPrice: "234000", originalDuration: 15, originalFullPrice: "4272000",
                originalGrant: "3921000", originalActualPrice: "351000",
            },
            schedules: [
                { id: 41, primaryEmployeeId: 7, secondaryEmployeeId: 12, teamSlotEmployeeIds: [7, 9, 12],
                    ownerAssignments: ["baby-a:12", "baby-b:9"] },
                { id: 57, primaryEmployeeId: 7, secondaryEmployeeId: 12, teamSlotEmployeeIds: [], ownerAssignments: [] },
            ],
        });
    });

    it("has no difference when the same values are read again", () => {
        expect(compareTerminationSnapshot(before, buildTerminationSnapshot(client, [schedule])))
            .toEqual({ changed: false, differences: [] });
    });

    it.each(Object.keys(client) as Array<keyof typeof client>)("names the changed client field %s", (field) => {
        const current = buildTerminationSnapshot({ ...client, [field]: null }, [schedule]);
        expect(compareTerminationSnapshot(before, current)).toEqual({ changed: true, differences: [`client.${field}`] });
    });

    it("keeps an earlier stamped schedule in both snapshots and ignores dates and other untracked fields", () => {
        const earlier = { ...schedule, id: 40, startDate, endDate, terminatedAt };
        const originalClient = { ...client, name: "Before", serviceStatus: "pending" };
        const currentClient = { ...originalClient, name: "After", serviceStatus: "terminated" };
        const original = buildTerminationSnapshot(originalClient, [earlier, schedule]);
        const editedSchedule = { ...earlier, endDate: startDate };
        const current = buildTerminationSnapshot(currentClient, [editedSchedule, schedule]);
        expect(current.schedules.map(({ id }) => id)).toEqual([40, 41]);
        expect(compareTerminationSnapshot(original, current)).toEqual({ changed: false, differences: [] });
    });

    it("names provider changes in the scalar schedule columns and active slots", () => {
        const current = buildTerminationSnapshot(client, [{
            ...schedule, primaryEmployeeId: 8, secondaryEmployeeId: null, recordTeamSlots: [{ employeeId: 8 }],
        }]);
        expect(compareTerminationSnapshot(before, current)).toEqual({
            changed: true,
            differences: ["schedule:41.primaryEmployeeId", "schedule:41.secondaryEmployeeId", "schedule:41.teamSlots"],
        });
    });

    it("detects a baby moving between existing providers", () => {
        const current = buildTerminationSnapshot(client, [{
            ...schedule, recordBabyAssignments: [{ babyId: "baby-b", employeeId: 9 }, { babyId: "baby-a", employeeId: 7 }],
        }]);
        expect(compareTerminationSnapshot(before, current))
            .toEqual({ changed: true, differences: ["schedule:41.owners"] });
    });

    it("names both a replaced schedule that drops out and its replacement", () => {
        const current = buildTerminationSnapshot(client, [{ ...schedule, id: 57 }]);
        expect(compareTerminationSnapshot(before, current))
            .toEqual({ changed: true, differences: ["schedules.removed:41", "schedules.added:57"] });
    });

    it.each([
        ["15:00 KST", "2026-12-10T06:00:00.000Z", "2026-12-10T15:00:00.000Z"],
        ["23:59:59.999 KST", "2026-12-10T14:59:59.999Z", "2026-12-10T15:00:00.000Z"],
        ["exactly midnight KST", "2026-12-10T15:00:00.000Z", "2026-12-11T15:00:00.000Z"],
        ["UTC midnight", "2026-12-11T00:00:00.000Z", "2026-12-11T15:00:00.000Z"],
    ])("closes at the next KST midnight after %s", (_, input, expected) => {
        expect(nextTerminationMidnight(new Date(input)).toISOString()).toBe(expected);
    });
});

describe("client termination marker store", () => {
    type Row = Prisma.admin_audit_eventGetPayload<object>;
    const scope = { branchId: "11111111-1111-4111-8111-111111111111", clientId: 1 };
    const actorUserId = "22222222-2222-4222-8222-222222222222";
    const payload = {
        actorUserId, terminatedAt, closesAt: nextTerminationMidnight(terminatedAt),
        window: { scheduleId: 41, employeeIds: [7] },
        stampedScheduleIds: [41], snapshot: before,
        cases: [{ id: "case-1", status: "IN_PROGRESS", version: 7, count: 10 }],
    };

    function store() {
        const rows: Row[] = [];
        const create = jest.fn(async ({ data }: { data: Prisma.admin_audit_eventUncheckedCreateInput }) => {
            const row = {
                id: String(rows.length + 1),
                createdAt: terminatedAt, correlationId: null, reason: null,
                beforePayload: null, afterPayload: null, ...data,
            } as Row;
            rows.push(row);
            return row;
        });
        const findMany = jest.fn(async ({ where, orderBy }: {
            where: Prisma.admin_audit_eventWhereInput;
            orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
        }) => {
            const result = rows.filter((row) => {
                const matches = (filter: unknown, value: string | null) => {
                    if (filter === undefined) return true;
                    if (filter && typeof filter === "object" && "in" in filter && Array.isArray(filter.in)) {
                        return filter.in.includes(value);
                    }
                    return filter === value;
                };
                return row.branchId === where.branchId && row.tenantId === where.tenantId
                    && row.targetType === where.targetType && row.targetId === where.targetId
                    && matches(where.action, row.action) && matches(where.correlationId, row.correlationId);
            });
            if (orderBy) {
                result.sort((left, right) => {
                    const timestampOrder = left.createdAt.getTime() - right.createdAt.getTime();
                    return (orderBy[0]?.createdAt === "asc" ? timestampOrder : -timestampOrder)
                        || (orderBy[1]?.id === "asc" ? left.id.localeCompare(right.id) : right.id.localeCompare(left.id));
                });
            }
            return result;
        });
        const findFirst = jest.fn(async (query: Parameters<typeof findMany>[0]) => (await findMany(query))[0] ?? null);
        return { db: { admin_audit_event: { create, findFirst, findMany } } as unknown as Prisma.TransactionClient, rows };
    }

    it("round-trips a request and rejects a missing payload field", async () => {
        const { db, rows } = store();
        const request = await appendTerminationRequestedMarker(db, scope, payload);
        expect(parseTerminationRequestedMarker(rows[0]!)).toEqual(request);
        expect(parseTerminationRequestedMarker({ ...rows[0]!, afterPayload: {
            terminatedAt: terminatedAt.toISOString(), window: null, stampedScheduleIds: [],
        } })).toBeNull();
    });

    it("reads the newest request, breaks timestamp ties by id, and resolves by correlation id", async () => {
        const { db } = store();
        const earlier = await appendTerminationRequestedMarker(db, scope, payload);
        const latest = await appendTerminationRequestedMarker(db, scope, payload);
        await appendTerminationResolutionMarker(db, { ...scope, id: latest.id }, {
            kind: "settled", reason: "trimmed", actorUserId, createdAt: payload.closesAt,
            beforePayload: { count: 10 }, afterPayload: { count: 6 },
        });
        await appendTerminationResolutionMarker(db, { ...scope, id: earlier.id }, {
            kind: "skipped", reason: "superseded", actorUserId, createdAt: payload.closesAt,
        });

        expect(await readLatestTerminationState(db, scope)).toEqual({
            requested: latest,
            resolution: {
                id: "3", kind: "settled", reason: "trimmed", createdAt: payload.closesAt,
                beforePayload: { count: 10 }, afterPayload: { count: 6 },
            },
        });
    });

    it("keeps a failed settlement pending and closes its window at the exact KST boundary", async () => {
        const { db } = store();
        const request = await appendTerminationRequestedMarker(db, scope, payload);
        await appendTerminationResolutionMarker(db, { ...scope, id: request.id }, {
            kind: "settle_failed", reason: "retry", actorUserId, createdAt: payload.closesAt,
        });

        const state = await readLatestTerminationState(db, scope);
        expect(state).toEqual({ requested: request, resolution: null });
        expect(isTerminationPending(state)).toBe(true);
        expect(isRecordWindowOpen(state, new Date(payload.closesAt.getTime() - 1))).toBe(true);
        expect(isRecordWindowOpen(state, payload.closesAt)).toBe(false);
        expect(isRecordWindowOpen({ requested: { ...request, window: null }, resolution: null }, terminatedAt)).toBe(false);
    });

    it("returns null without a request or when the newest request is malformed", async () => {
        const { db, rows } = store();
        expect(await readLatestTerminationState(db, scope)).toBeNull();
        await appendTerminationRequestedMarker(db, scope, payload);
        const request = await appendTerminationRequestedMarker(db, scope, payload);
        const latest = rows.find(({ id }) => id === request.id)!;
        expect(latest.action).toBe(CLIENT_TERMINATION_REQUESTED_ACTION);
        latest.beforePayload = { cases: [] };

        expect(await readLatestTerminationState(db, scope)).toBeNull();
    });

    it("returns parsed open requests oldest first, excluding resolved and malformed rows", async () => {
        const { db, rows } = store();
        const recent = await appendTerminationRequestedMarker(db, scope, payload);
        const oldest = await appendTerminationRequestedMarker(db, scope, {
            ...payload, terminatedAt: new Date("2026-12-09T06:00:00.000Z"), closesAt: new Date("2026-12-09T15:00:00.000Z"),
        });
        const resolved = await appendTerminationRequestedMarker(db, scope, payload);
        rows.push({ ...rows[0]!, id: "invalid", afterPayload: {} });
        await appendTerminationResolutionMarker(db, { ...scope, id: resolved.id }, {
            kind: "settled", reason: "no_record", actorUserId,
        });
        expect(rows.at(-1)?.action).toBe(CLIENT_TERMINATION_SETTLED_ACTION);
        expect(await readOpenTerminationMarkers(db, scope)).toEqual([oldest, recent]);
    });
});
