import {
    CLIENT_LIVE_SCHEDULE_ORDER,
    clientLiveScheduleWhere,
} from "application/policies/employee-schedule-invariants.policy";

describe("client live schedule lookup", () => {
    it("selects the newest non-replaced, non-terminated schedule for the client and branch", () => {
        const scope = { branchId: "branch-1", clientId: 7 };

        expect(clientLiveScheduleWhere(scope)).toStrictEqual({
            branchId: "branch-1", clientId: 7, replaced: false, terminatedAt: null,
        });
        expect(CLIENT_LIVE_SCHEDULE_ORDER).toStrictEqual({ id: "desc" });
    });
});
