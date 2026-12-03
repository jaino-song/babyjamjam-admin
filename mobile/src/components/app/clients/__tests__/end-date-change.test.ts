import type { ClientUpdateFormFields } from "../client-update-payload";
import { isEndDateOnlyChange } from "../end-date-change";

const baseline: ClientUpdateFormFields = {
    name: "테스트 고객",
    primaryEmployeeId: null,
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    startDate: "2026-04-03",
    endDate: "2026-04-30",
    duration: 20,
    allowSaturdayService: false,
    allowSundayService: false,
    allowHolidayService: true,
};
const changed = { ...baseline, endDate: "2026-04-28" };

describe("isEndDateOnlyChange", () => {
    it("accepts a changed end when the start, duration and service-day flags are equal", () => {
        expect(isEndDateOnlyChange(baseline, changed)).toBe(true);
    });

    it("uses serialized fields and ignores edits outside the service period and flags", () => {
        expect(isEndDateOnlyChange(
            { ...baseline, startDate: "", duration: undefined },
            { ...changed, startDate: null, duration: null, name: "수정된 이름" },
        )).toBe(true);
    });

    it.each<Partial<ClientUpdateFormFields>>([
        { startDate: "2026-04-01" },
        { duration: 18 },
        { allowSaturdayService: true },
        { allowSundayService: true },
        { allowHolidayService: false },
        { allowSaturdayService: undefined },
        { endDate: baseline.endDate },
        { endDate: "" },
        { endDate: null },
    ])("rejects %o", (override) => {
        expect(isEndDateOnlyChange(baseline, { ...changed, ...override })).toBe(false);
    });
});
