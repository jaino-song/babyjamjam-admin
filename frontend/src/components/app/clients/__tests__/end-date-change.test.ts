import type { ClientFormData } from "@/features/clients/types";
import { hasTrimPricingEdits, isEndDateOnlyChange } from "../end-date-change";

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

describe("hasTrimPricingEdits", () => {
    const stored = { voucherClient: true, type: "A통합1형", fullPrice: "100", grant: "60", actualPrice: "40" };
    const cases = [
        ["voucherClient", false, true],
        ["type", "A통합2형", true],
        ["fullPrice", "90", false],
        ["grant", "50", false],
        ["actualPrice", "30", false],
    ] as const;

    it.each(cases)("checks a changed %s with and without a manual price edit", (field, value, blocksAutoFill) => {
        const draft = { ...stored, [field]: value };
        expect(hasTrimPricingEdits(stored, draft, true)).toBe(true);
        expect(hasTrimPricingEdits(stored, draft, false)).toBe(blocksAutoFill);
    });

    it("allows unchanged prices, including unset prices displayed as empty", () => {
        expect(hasTrimPricingEdits(stored, { ...stored }, true)).toBe(false);
        expect(hasTrimPricingEdits({ ...stored, grant: null }, { ...stored, grant: "" }, true)).toBe(false);
    });
});
