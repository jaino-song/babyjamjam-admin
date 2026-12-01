import { createKrBusinessDayCalendar, getKoreanHolidays, KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { dueForServiceEnd, dueForServiceStart } from "../dashboard-due";

const TODAY = new Date(2026, 6, 7, 12, 0, 0);

describe("dashboard due labels", () => {
  it("describes waiting timing by service start", () => {
    expect(dueForServiceStart({ startDate: "2026-07-14" }, TODAY, KR_BUILTIN_CALENDAR)).toMatchObject({
      due: "서비스 시작 5 영업일 남음",
      dueTone: "soon",
    });
  });

  it("describes active timing by service end business days", () => {
    expect(dueForServiceEnd({ endDate: "2026-07-16" }, TODAY, KR_BUILTIN_CALENDAR)).toMatchObject({
      due: "서비스 종료 7 영업일 남음",
      dueTone: "soon",
    });
  });

  it("counts a branch-added holiday as a non-business day", () => {
    // 2026-07-08 is the next business day for the built-in list; the branch closes that day.
    const branchCalendar = createKrBusinessDayCalendar([...getKoreanHolidays(2026), "2026-07-08"], {
      version: "kr-db-test",
      supportedYears: [2026],
    });

    expect(dueForServiceEnd({ endDate: "2026-07-16" }, TODAY, KR_BUILTIN_CALENDAR)).toMatchObject({
      due: "서비스 종료 7 영업일 남음",
    });
    expect(dueForServiceEnd({ endDate: "2026-07-16" }, TODAY, branchCalendar)).toMatchObject({
      due: "서비스 종료 6 영업일 남음",
    });
  });

  it("shows no due text for a year the calendar does not cover", () => {
    const branchCalendar = createKrBusinessDayCalendar([...getKoreanHolidays(2026)], {
      version: "kr-db-test",
      supportedYears: [2026],
    });

    expect(dueForServiceEnd({ endDate: "2031-01-02" }, TODAY, branchCalendar)).toBeNull();
  });
});
