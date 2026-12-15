import { reconcileClientServiceStatus, type ClientServiceStatusReconcileDb } from "application/policies/client-service-status-reconcile.policy";

const NOON = new Date("2026-12-09T03:00:00.000Z");
const TARGET = { branchId: "b1", clientId: 5 };
const OVERDUE_CLIENT = {
    id: 5,
    deletedAt: null,
    serviceStatus: "completed",
    startDate: new Date("2026-11-10T00:00:00.000Z"),
    endDate: new Date("2026-12-05T00:00:00.000Z"),
    bookingConfirmedAt: new Date("2026-10-30T03:00:00.000Z"),
};
const OPEN_CASE = { clientId: 5, completedAt: null, status: "IN_PROGRESS" };

describe("reconcileClientServiceStatus", () => {
    const findFirst = jest.fn();
    const updateMany = jest.fn();
    const findMany = jest.fn();
    const db = { client: { findFirst, updateMany }, service_record_case: { findMany } } as unknown as ClientServiceStatusReconcileDb;

    beforeEach(() => {
        findFirst.mockReset().mockResolvedValue(OVERDUE_CLIENT);
        updateMany.mockReset().mockResolvedValue({ count: 1 });
        findMany.mockReset().mockResolvedValue([OPEN_CASE]);
    });

    it.each([[1, "updated"], [0, "stale"]])(
        "reports overdue completion with %i affected row(s) as %s",
        async (count, expected) => {
            findFirst.mockResolvedValue({ ...OVERDUE_CLIENT, serviceStatus: "active" });
            updateMany.mockResolvedValue({ count });

            expect(await reconcileClientServiceStatus(db, TARGET, NOON)).toBe(expected);
            expect(findFirst).toHaveBeenCalledTimes(1);
            expect(findFirst).toHaveBeenCalledWith({
                where: { id: 5, branchId: "b1" },
                select: {
                    id: true,
                    deletedAt: true,
                    serviceStatus: true,
                    startDate: true,
                    endDate: true,
                    bookingConfirmedAt: true,
                },
            });
            expect(findMany).not.toHaveBeenCalled();
            expect(updateMany).toHaveBeenCalledTimes(1);
            expect(updateMany).toHaveBeenCalledWith({
                where: {
                    id: 5, branchId: "b1", serviceStatus: "active", deletedAt: null,
                    startDate: OVERDUE_CLIENT.startDate, endDate: OVERDUE_CLIENT.endDate,
                    bookingConfirmedAt: OVERDUE_CLIENT.bookingConfirmedAt,
                },
                data: { serviceStatus: "completed" },
            });
        },
    );

    it("uses the supplied clock to resolve waiting before service starts", async () => {
        findFirst.mockResolvedValue({ ...OVERDUE_CLIENT, serviceStatus: "active" });
        findMany.mockResolvedValue([]);

        expect(await reconcileClientServiceStatus(db, TARGET, new Date("2026-11-01T03:00:00.000Z"))).toBe("updated");
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { serviceStatus: "waiting" } }));

        expect(await reconcileClientServiceStatus(db, TARGET, NOON)).toBe("updated");
        expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({ data: { serviceStatus: "completed" } }));
    });

    it("stores completed when all cases are closed before the end date", async () => {
        findFirst.mockResolvedValue({
            ...OVERDUE_CLIENT,
            serviceStatus: "active",
            endDate: new Date("2026-12-20T00:00:00.000Z"),
        });
        findMany.mockResolvedValue([
            { clientId: 5, completedAt: NOON, status: "READY_TO_FINALIZE" },
            { clientId: 5, completedAt: null, status: "FINALIZING" },
        ]);

        expect(await reconcileClientServiceStatus(db, TARGET, NOON)).toBe("updated");
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { serviceStatus: "completed" } }));
    });

    it.each(["completed", "terminated"])("does not write when the stored status stays %s", async (serviceStatus) => {
        findFirst.mockResolvedValue({ ...OVERDUE_CLIENT, serviceStatus });

        expect(await reconcileClientServiceStatus(db, TARGET, NOON)).toBe("unchanged");
        expect(updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["missing", null],
        ["deleted", { ...OVERDUE_CLIENT, deletedAt: NOON }],
    ])("skips a %s client without reading cases or writing status", async (_description, client) => {
        findFirst.mockResolvedValue(client);

        expect(await reconcileClientServiceStatus(db, TARGET, NOON)).toBe("skipped");
        expect(findMany).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
    });
});
