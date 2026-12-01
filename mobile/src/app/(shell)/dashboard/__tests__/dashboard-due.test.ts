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

  it.each([
    { startDate: "2026-07-07", due: "서비스 시작 오늘", dueTone: "urgent" },
    { startDate: "2026-07-08", due: "서비스 시작 1 영업일 남음", dueTone: "urgent" },
    { startDate: "2026-07-10", due: "서비스 시작 3 영업일 남음", dueTone: "urgent" },
    { startDate: "2026-07-13", due: "서비스 시작 4 영업일 남음", dueTone: "soon" },
    { startDate: "2026-07-06", due: "서비스 시작 1 영업일 경과", dueTone: "urgent" },
  ])("labels service start on $startDate as $due ($dueTone)", ({ startDate, due, dueTone }) => {
    expect(dueForServiceStart({ startDate }, TODAY, KR_BUILTIN_CALENDAR)).toEqual({ due, dueTone });
  });

  it.each([
    { endDate: "2026-07-07", due: "서비스 종료 오늘", dueTone: "urgent" },
    { endDate: "2026-07-08", due: "서비스 종료 1 영업일 남음", dueTone: "urgent" },
    { endDate: "2026-07-10", due: "서비스 종료 3 영업일 남음", dueTone: "urgent" },
    { endDate: "2026-07-13", due: "서비스 종료 4 영업일 남음", dueTone: "soon" },
  ])("labels service end on $endDate as $due ($dueTone)", ({ endDate, due, dueTone }) => {
    expect(dueForServiceEnd({ endDate }, TODAY, KR_BUILTIN_CALENDAR)).toEqual({ due, dueTone });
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

describe("dashboard due labels from Friday", () => {
  const friday = new Date("2026-06-12T03:00:00Z");

  it.each([
    ["2026-06-13", "서비스 시작 6/13(토)"],
    ["2026-06-14", "서비스 시작 6/14(일)"],
    ["2026-06-12", "서비스 시작 오늘"],
  ])("labels service starting on %s", (startDate, due) => {
    expect(dueForServiceStart({ startDate }, friday, KR_BUILTIN_CALENDAR)).toEqual({
      due,
      dueTone: "urgent",
    });
  });

  it("labels a Saturday end with the date for clients without Saturday service", () => {
    expect(dueForServiceEnd({ endDate: "2026-06-13" }, friday, KR_BUILTIN_CALENDAR)).toEqual({
      due: "서비스 종료 6/13(토)",
      dueTone: "urgent",
    });
  });

  it("counts Saturday for clients with Saturday service", () => {
    const client = { endDate: "2026-06-13", allowSaturdayService: true };
    expect(dueForServiceEnd(client, friday, KR_BUILTIN_CALENDAR)).toEqual({
      due: "서비스 종료 1 영업일 남음",
      dueTone: "urgent",
    });
  });
});
