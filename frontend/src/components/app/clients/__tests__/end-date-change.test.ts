import type { ClientFormData } from "@/features/clients/types";
import { isEndDateOnlyChange } from "../end-date-change";

const baseline: ClientFormData = {
    name: "고객",
    birthday: "900101",
    address: "인천시",
    phone: "01012345678",
    primaryEmployeeId: null,
    careCenter: false,
    startDate: "2026-04-03",
    endDate: "2026-04-30",
    duration: 20,
    voucherClient: false,
    breastPump: false,
};
const changed = { ...baseline, endDate: "2026-04-28" };

describe("isEndDateOnlyChange", () => {
    it("compares the serialized period and flags without counting other edits", () => {
        expect(isEndDateOnlyChange(baseline, { ...changed, name: "새 이름", allowSaturdayService: false })).toBe(true);
    });

    it.each<Partial<ClientFormData>>([
        { startDate: "2026-04-02" },
        { duration: 18 },
        { allowSaturdayService: true },
        { allowSundayService: true },
        { allowHolidayService: true },
        { endDate: baseline.endDate },
        { endDate: "" },
    ])("does not count %j as an end-date-only change", (fields) => {
        expect(isEndDateOnlyChange(baseline, { ...changed, ...fields })).toBe(false);
    });
});
