import { resolveVoucherLookupYear } from "./voucher-year";

describe("resolveVoucherLookupYear", () => {
  it("uses the current year at a calendar-year rollover when no service date is set", () => {
    expect(resolveVoucherLookupYear({ availableYears: [2026, 2027], currentYear: 2027 })).toBe(2027);
  });

  it("preserves a historical service year after the calendar rolls forward", () => {
    expect(resolveVoucherLookupYear({
      endDate: "2026-12-31", availableYears: [2026, 2027], currentYear: 2027,
    })).toBe(2026);
  });

  it("uses the service start year when the service crosses New Year", () => {
    expect(resolveVoucherLookupYear({
      startDate: "2026-12-14", endDate: "2027-01-05", availableYears: [2027, 2026, 2025], currentYear: 2027,
    })).toBe(2026);
  });

  it("uses the newest available year when the service date is missing and current year is unavailable", () => {
    expect(resolveVoucherLookupYear({ availableYears: [2025, 2026], currentYear: 2027 })).toBe(2026);
  });

  it("keeps a valid service year while the years query is still empty", () => {
    expect(resolveVoucherLookupYear({ endDate: "2026-01-03", availableYears: [], currentYear: 2027 })).toBe(2026);
    expect(resolveVoucherLookupYear({ startDate: "2026-01-03", availableYears: [], currentYear: 2027 })).toBe(2026);
  });

  it("does not infer a policy year from an invalid service date", () => {
    expect(resolveVoucherLookupYear({
      endDate: "2026-02-30", availableYears: [2025, 2026], currentYear: 2027,
    })).toBe(2026);
    expect(resolveVoucherLookupYear({
      startDate: "2026-02-30", endDate: "2027-01-05", availableYears: [2027, 2026], currentYear: 2026,
    })).toBe(2027);
  });

  it.each([
    ["service year is available", "2026-01-03", [2025, 2026], 2027, 2026],
    ["service year is unavailable but current year is available", "2024-01-03", [2026, 2027], 2027, 2027],
    ["neither service nor current year is available", "2024-01-03", [2025, 2026], 2027, 2026],
    ["no date and current year is available", undefined, [2026, 2027], 2027, 2027],
  ])("matches the desktop fallback order when %s", (_caseName, endDate, availableYears, currentYear, expected) => {
    expect(resolveVoucherLookupYear({ endDate, availableYears, currentYear })).toBe(expected);
  });

  it.each([
    ["the start year is available", "2027-01-04", "2027-01-05", [2027, 2026], 2026, 2027],
    ["the start year is unavailable", "2030-01-04", "2027-01-05", [2027, 2026], 2026, 2026],
    ["only the end date is given", undefined, "2027-01-05", [2027, 2026], 2026, 2027],
    ["no dates are given and current year is available", undefined, undefined, [2027, 2026], 2026, 2026],
  ])("resolves the price year when %s", (_caseName, startDate, endDate, availableYears, currentYear, expected) => {
    expect(resolveVoucherLookupYear({ startDate, endDate, availableYears, currentYear })).toBe(expected);
  });
});
