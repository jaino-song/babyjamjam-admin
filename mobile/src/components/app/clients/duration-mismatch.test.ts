import { createKrBusinessDayCalendar, getKoreanHolidays, KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import {
  calendarYearsForDates,
  getServiceDateDurationCheck,
  getServiceDateDurationPeriodKey,
} from "./duration-mismatch";

describe("getServiceDateDurationCheck", () => {
  it("detects the 15-session versus four-business-day period without changing either value", () => {
    const result = getServiceDateDurationCheck("2026-09-03", "2026-09-08", 15, KR_BUILTIN_CALENDAR);

    expect(result.businessDays).toBe(4);
    expect(result.hasMismatch).toBe(true);
    expect(result.periodKey).toBe(
      getServiceDateDurationPeriodKey("2026-09-03", "2026-09-08", 15),
    );
  });

  it("does not request confirmation for a matching business-day period", () => {
    const result = getServiceDateDurationCheck("2026-09-03", "2026-09-23", 15, KR_BUILTIN_CALENDAR);

    expect(result.businessDays).toBe(15);
    expect(result.hasMismatch).toBe(false);
  });

  it.each([0, -1, 1.5, null])("does not treat %s as an allowed positive duration", (duration) => {
    const result = getServiceDateDurationCheck("2026-09-03", "2026-09-08", duration, KR_BUILTIN_CALENDAR);

    expect(result.hasMismatch).toBe(false);
  });

  it("counts a branch-added holiday as a non-business day", () => {
    const branchCalendar = createKrBusinessDayCalendar([...getKoreanHolidays(2026), "2026-09-10"], {
      version: "kr-db-test",
      supportedYears: [2026],
    });

    const result = getServiceDateDurationCheck("2026-09-03", "2026-09-23", 15, branchCalendar);

    expect(result.businessDays).toBe(14);
    expect(result.hasMismatch).toBe(true);
  });

  it("uses a distinct confirmation key whenever the period changes", () => {
    const original = getServiceDateDurationPeriodKey("2026-09-03", "2026-09-08", 15);
    const changedEndDate = getServiceDateDurationPeriodKey("2026-09-03", "2026-09-09", 15);
    const changedDuration = getServiceDateDurationPeriodKey("2026-09-03", "2026-09-08", 20);

    expect(changedEndDate).not.toBe(original);
    expect(changedDuration).not.toBe(original);
  });
});

describe("calendarYearsForDates", () => {
  it("requests each date year and the year after the start date", () => {
    expect(calendarYearsForDates("2030-12-30", "2032-01-02")).toEqual([2030, 2031, 2032]);
    expect(calendarYearsForDates("2030-12-30", "2031-01-02")).toEqual([2030, 2031]);
  });

  it("skips empty, partial, and invalid dates", () => {
    expect(calendarYearsForDates("2030-12", null)).toEqual([]);
    expect(calendarYearsForDates(undefined, "2030-02-31")).toEqual([]);
  });
});
