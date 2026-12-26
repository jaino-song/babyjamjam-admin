import { loadClientRecordCompletion, loadClientServiceStatus, type ClientRecordCompletionDb } from "infrastructure/database/utils/client-record-completion.loader";

describe("loadClientRecordCompletion", () => {
    const completedAt = new Date("2026-12-05T03:00:00.000Z");
    const findMany = jest.fn();
    const db = { service_record_case: { findMany } } as unknown as ClientRecordCompletionDb;
    const findLatches = jest.fn();
    const dbWithAudit = {
        service_record_case: { findMany }, admin_audit_event: { findMany: findLatches },
    } as unknown as ClientRecordCompletionDb;

    beforeEach(() => {
        findMany.mockReset();
        findLatches.mockReset().mockResolvedValue([]);
    });

    it("does not query when there are no requested clients", async () => {
        expect(await loadClientRecordCompletion(dbWithAudit, "b1", [])).toEqual(new Map());
        expect(findMany).not.toHaveBeenCalled();
        expect(findLatches).toHaveBeenCalledTimes(0);
    });

    it("loads countable cases once for unique client ids and omits clients without cases", async () => {
        findMany.mockResolvedValue([
            { clientId: 7, completedAt: null, status: "IN_PROGRESS" },
            { clientId: 9, completedAt, status: "READY_TO_FINALIZE" },
            { clientId: 9, completedAt: null, status: "DOCUMENTS_CREATED" },
        ]);

        const completion = await loadClientRecordCompletion(db, "b1", [7, 7, 9, 11]);

        expect(findMany).toHaveBeenCalledTimes(1);
        expect(findMany).toHaveBeenCalledWith({
            where: {
                branchId: "b1",
                clientId: { in: [7, 9, 11] },
                status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] },
                OR: [{ babyId: null }, { baby: { is: { active: true } } }],
            },
            select: { clientId: true, completedAt: true, status: true },
        });
        expect(completion).toEqual(new Map([[7, "incomplete"], [9, "complete"]]));
        expect(completion.has(11)).toBe(false);
    });

    it("ignores rows without a client id", async () => {
        findMany.mockResolvedValue([
            { clientId: null, completedAt: null, status: "IN_PROGRESS" },
            { clientId: 9, completedAt, status: "READY_TO_FINALIZE" },
        ]);

        expect(await loadClientRecordCompletion(db, "b1", [9])).toEqual(new Map([[9, "complete"]]));
    });

    it.each([
        {
            label: "noncanonical targets",
            targets: new Set(["007", "7.0", "001", "83"]),
            expected: new Map([[7, "incomplete"], [9, "complete"]]),
        },
        {
            label: "a canonical target alongside noncanonical targets",
            targets: new Set(["007", "7.0", "7", "001", "83"]),
            expected: new Map([[7, "latched"], [9, "complete"]]),
        },
        {
            label: "a known empty set",
            targets: new Set<string>(),
            expected: new Map([[7, "incomplete"], [9, "complete"]]),
        },
    ])("uses $label without reading the audit model for requested clients", async ({ targets, expected }) => {
        findMany.mockResolvedValue([
            { clientId: 7, completedAt: null, status: "IN_PROGRESS" },
            { clientId: 9, completedAt, status: "READY_TO_FINALIZE" },
        ]);

        const completion = await loadClientRecordCompletion(dbWithAudit, "b1", [7, 9, 1], targets);

        expect(findLatches).toHaveBeenCalledTimes(0);
        expect(completion).toEqual(expected);
    });

    it("reads latches for the requested clients when the preload is absent", async () => {
        findMany.mockResolvedValue([{ clientId: 7, completedAt: null, status: "IN_PROGRESS" }]);
        findLatches.mockResolvedValue([{ targetId: "7" }]);

        const completion = await loadClientRecordCompletion(dbWithAudit, "b1", [7, 7, 9]);

        expect(completion).toEqual(new Map([[7, "latched"]]));
        expect(findLatches).toHaveBeenCalledTimes(1);
        expect(findLatches).toHaveBeenCalledWith({
            where: {
                branchId: "b1", action: "client.service_record_completion", targetType: "client",
                targetId: { in: ["7", "9"] },
            },
            select: { targetId: true },
        });
    });
});

it.each([
    ["a waiting client", "2026-12-10", "2026-12-20", "2026-12-09"],
    ["an active client ending below the rule start", "2026-11-20", "2026-11-30", "2026-11-29"],
])("honors the completion latch for %s", async (_label, start, end, today) => {
    const findFirst = jest.fn().mockResolvedValue({ createdAt: new Date("2026-12-04Z") });
    const findMany = jest.fn();
    const db = { service_record_case: { findMany }, admin_audit_event: { findFirst } } as unknown as ClientRecordCompletionDb;
    const facts = {
        serviceStatus: "active", bookingConfirmedAt: new Date("2026-11-01Z"), startDate: new Date(start), endDate: new Date(end),
    };

    await expect(loadClientServiceStatus(db, "b1", 7, facts, new Date(today))).resolves.toBe("completed");

    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { branchId: "b1", targetType: "client", targetId: "7", action: "client.service_record_completion" },
    }));
    expect(findMany).not.toHaveBeenCalled();
});
