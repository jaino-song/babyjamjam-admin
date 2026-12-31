import { resolveVoucherLookupYear } from "./voucher-year";

describe("resolveVoucherLookupYear", () => {
  const availableYears = [2027, 2026, 2025];

  it.each([
    ["uses the start year across New Year", "2026-12-14", "2027-01-05", 2027, 2026],
    ["uses a listed future start year", "2027-01-04", null, 2026, 2027],
    ["uses the end year when the start is missing", null, "2027-01-05", 2026, 2027],
    ["uses the current year without service dates", null, null, 2026, 2026],
    ["uses the current year when the valid start year is unavailable", "2030-01-04", "2027-01-05", 2026, 2026],
    ["uses the newest listed year when the current year is unavailable", null, null, 2028, 2027],
    ["uses the end year when the start is impossible", "2026-02-30", "2027-01-05", 2026, 2027],
    ["uses the current year when both dates are impossible", "2026-02-30", "2027-02-29", 2026, 2026],
  ] as const)("%s", (_description, startDate, endDate, currentYear, expected) => {
    expect(resolveVoucherLookupYear({ startDate, endDate, availableYears, currentYear })).toBe(expected);
  });

  it("uses a valid start year while the year list is empty", () => {
    expect(resolveVoucherLookupYear({
      startDate: "2026-12-14",
      endDate: "2027-01-05",
      availableYears: [],
      currentYear: 2027,
    })).toBe(2026);
  });
});
