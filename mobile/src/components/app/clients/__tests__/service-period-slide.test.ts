import { createKrBusinessDayCalendar } from "@/lib/date/business-days";
import { slideServicePeriodEnd } from "../service-period-slide";

const calendar = createKrBusinessDayCalendar([], { supportedYears: [2026] });
const delayed = { startDate: "2026-11-02", endDate: "2026-11-17" };
const input = { calendar, heldCalendar: calendar, held: delayed, nextStartDate: "2026-11-03" };

describe("slideServicePeriodEnd", () => {
  it("H1 preserves all 12 service days of a delayed period", () => {
    expect(slideServicePeriodEnd(input)).toEqual({ endDate: "2026-11-18", days: 12 });
  });

  it("H2 preserves the 10 service days of a normal period", () => {
    expect(slideServicePeriodEnd({ ...input, held: { ...delayed, endDate: "2026-11-13" } }))
      .toEqual({ endDate: "2026-11-16", days: 10 });
  });

  it("H3 rejects a missing, invalid, empty or reversed period and an invalid next start", () => {
    for (const held of [
      null,
      { ...delayed, startDate: "2026-02-30" },
      { ...delayed, startDate: "" },
      { ...delayed, endDate: "2026-11-17T00:00:00" },
      { ...delayed, endDate: "" },
      { ...delayed, endDate: "2026-10-30" },
    ]) expect(slideServicePeriodEnd({ ...input, held })).toBeNull();
    expect(slideServicePeriodEnd({ ...input, nextStartDate: "2026-11-31" })).toBeNull();
  });

  it("H4 counts with the old policy and calculates with Saturday service", () => {
    const withSaturday = calendar.withServiceDays({ saturday: true, sunday: false, holiday: false });
    expect(slideServicePeriodEnd({ ...input, calendar: withSaturday }))
      .toEqual({ endDate: "2026-11-16", days: 12 });
  });

  it("H5 falls back when the held calendar does not cover the old year", () => {
    const heldCalendar = createKrBusinessDayCalendar([], { supportedYears: [2032, 2033] });
    expect(slideServicePeriodEnd({ ...input, heldCalendar })).toBeNull();
  });

  it("H6 propagates an unsupported year while calculating the new end", () => {
    expect(() => slideServicePeriodEnd({ ...input, nextStartDate: "2026-12-31" })).toThrow();
  });
});
