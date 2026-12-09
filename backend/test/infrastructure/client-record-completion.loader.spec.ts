import { loadClientRecordCompletion, type ClientRecordCompletionDb } from "infrastructure/database/utils/client-record-completion.loader";

describe("loadClientRecordCompletion", () => {
    const completedAt = new Date("2026-12-05T03:00:00.000Z");
    const findMany = jest.fn();
    const db = { service_record_case: { findMany } } as unknown as ClientRecordCompletionDb;

    beforeEach(() => {
        findMany.mockReset();
    });

    it("does not query when there are no requested clients", async () => {
        expect(await loadClientRecordCompletion(db, "b1", [])).toEqual(new Map());
        expect(findMany).not.toHaveBeenCalled();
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
});
