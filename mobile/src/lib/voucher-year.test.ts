import { getVoucherRepricingOpening, resolveVoucherLookupYear, resolveVoucherRepricing } from "./voucher-year";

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

describe("voucher repricing across price years", () => {
  const type = "A통합1형";
  const amounts2025 = { fullPrice: "1,800,000", grant: "1,000,000", actualPrice: "800,000" };
  const amounts2026 = { fullPrice: "2000000", grant: "1100000", actualPrice: "900000" };
  const amounts2027 = { fullPrice: "2200000", grant: "1200000", actualPrice: "1000000" };
  const row = (year: number | undefined, amounts: typeof amounts2026, duration = "10") => (
    { id: year ?? 0, type, duration, ...amounts, year }
  );
  const table = [row(2025, amounts2025), row(2026, amounts2026), row(2027, amounts2027)];
  const ready = (data: ReturnType<typeof row>[]) => ({ data, isError: false, isLoading: false, isPaused: false });
  const loading = { data: undefined, isError: false, isLoading: true, isPaused: false };
  const stored = (startDate: string | null, amounts: typeof amounts2026) => (
    { voucherClient: true, type, duration: 10, startDate, endDate: "2026-01-06", ...amounts }
  );
  const reprice = (
    startDate: string | null,
    amounts: typeof amounts2026,
    movedTo: string,
    comparison: ReturnType<typeof row>[] = table,
    availableYears: number[] = [2027, 2026, 2025],
  ) => {
    const year = Number(movedTo.slice(0, 4));
    return resolveVoucherRepricing(
      getVoucherRepricingOpening(stored(startDate, amounts), movedTo, year, { availableYears }),
      ready(comparison),
      ready(table.filter((priceRow) => priceRow.year === year)),
    );
  };

  it("re-prices amounts found in another listed year's table than the opening year's", () => {
    expect(reprice("2025-12-20", amounts2026, "2027-01-04")).toMatchObject({ pending: false, prices: amounts2027 });
  });

  it.each([
    ["comma-formatted rows and plain stored digits", { fullPrice: "1800000", grant: "1000000", actualPrice: "800000" }],
    ["plain rows and comma-formatted stored amounts", { fullPrice: "2,000,000", grant: "1,100,000", actualPrice: "900,000" }],
  ])("compares %s as equal amounts", (_case, amounts) => {
    expect(reprice("2026-12-28", amounts, "2027-01-04")).toMatchObject({ pending: false, prices: amounts2027 });
  });

  it.each([
    ["one amount was changed by hand", { ...amounts2026, grant: "42000" }],
    ["the three amounts come from different years", { ...amounts2026, grant: "1,000,000" }],
  ])("keeps the stored amounts when %s", (_case, amounts) => {
    expect(reprice("2025-12-20", amounts, "2027-01-04")).toMatchObject({ pending: false, prices: null });
  });

  it("ignores rows without a year when comparing", () => {
    const comparison = [row(undefined, amounts2026), row(2025, amounts2025), row(2027, amounts2027)];
    expect(reprice("2025-12-20", amounts2026, "2027-01-04", comparison)).toMatchObject({ pending: false, prices: null });
  });

  it("ignores rows of a year that is not listed", () => {
    expect(reprice("2025-12-20", amounts2026, "2027-01-04", table, [2027, 2025]))
      .toMatchObject({ pending: false, prices: null });
  });

  it("compares the row of the stored duration only", () => {
    const comparison = [row(2025, amounts2025), row(2026, amounts2026, "15"), row(2027, amounts2027)];
    expect(reprice("2025-12-20", amounts2026, "2027-01-04", comparison)).toMatchObject({ pending: false, prices: null });
  });

  it("waits for the rows it compares with", () => {
    const opening = getVoucherRepricingOpening(
      stored("2025-12-20", amounts2026), "2027-01-04", 2027, { availableYears: [2027, 2026, 2025] },
    );
    expect(resolveVoucherRepricing(opening, loading, ready([row(2027, amounts2027)])))
      .toMatchObject({ pending: true, prices: null });
  });

  it("waits for the new year's own rows, and keeps the amounts when they fail", () => {
    const opening = getVoucherRepricingOpening(
      stored("2025-12-20", amounts2026), "2027-01-04", 2027, { availableYears: [2027, 2026, 2025] },
    );
    expect(resolveVoucherRepricing(opening, ready(table), loading)).toMatchObject({ pending: true, prices: null });
    expect(resolveVoucherRepricing(opening, ready(table), { ...ready([row(2027, amounts2027)]), isError: true }))
      .toMatchObject({ pending: false, prices: null });
  });

  it("does not re-price a date moved within the opening year", () => {
    expect(reprice("2025-12-20", amounts2026, "2025-12-27")).toBeNull();
  });

  it.each([
    ["empty", null],
    ["of a year without a table", "2028-01-03"],
  ])("treats a listed new start date as a year change when the stored one is %s", (_case, startDate) => {
    expect(reprice(startDate, amounts2026, "2027-01-04")).toMatchObject({ pending: false, prices: amounts2027 });
    expect(reprice(startDate, amounts2027, "2027-01-04")).toMatchObject({ pending: false, prices: null });
  });
});
