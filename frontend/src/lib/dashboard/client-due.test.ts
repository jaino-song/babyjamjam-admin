import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR, KR_BUILTIN_HOLIDAYS } from "@/lib/date/business-days";
import {
  calendarForServiceDays,
  getDashboardClientDueLabel,
  getServiceEndDueLabel,
  getServiceStartDueLabel,
} from "./client-due";

const TODAY = new Date(2026, 6, 7, 12, 0, 0);
const BRANCH_CALENDAR = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-07-10"], {
  version: "kr-db-test",
  supportedYears: [2025, 2026, 2027],
});

const BASE_CLIENT = {
  serviceStatus: "active",
  startDate: "2026-07-01",
  endDate: "2026-07-16",
  createdAt: "2026-07-05",
} as const;

describe("getDashboardClientDueLabel", () => {
  it("uses service start business days for contract-required items", () => {
    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, startDate: "2026-07-08" },
        { contractRequired: true, today: TODAY },
      ),
    ).toBe("서비스 시작 1 영업일 남음");

    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, startDate: "2026-07-06" },
        { contractRequired: true, today: TODAY },
      ),
    ).toBe("서비스 시작 1 영업일 경과");
  });

  it("uses service start business days for waiting or upcoming items", () => {
    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, serviceStatus: "waiting", startDate: "2026-07-14" },
        { today: TODAY },
      ),
    ).toBe("서비스 시작 5 영업일 남음");

    expect(
      getDashboardClientDueLabel(BASE_CLIENT, { upcoming: true, today: TODAY }),
    ).toBe("서비스 시작 4 영업일 경과");
  });

  it("uses service end business days for active items", () => {
    expect(
      getDashboardClientDueLabel(BASE_CLIENT, { today: TODAY }),
    ).toBe("서비스 종료 7 영업일 남음");

    // The branch closed Fri 07-10, so one fewer business day remains.
    expect(
      getDashboardClientDueLabel(BASE_CLIENT, { today: TODAY, calendar: BRANCH_CALENDAR }),
    ).toBe("서비스 종료 6 영업일 남음");
  });

  it("does not show completed or terminated due labels", () => {
    expect(
      getDashboardClientDueLabel({ ...BASE_CLIENT, serviceStatus: "completed" }, { today: TODAY }),
    ).toBeNull();

    expect(
      getDashboardClientDueLabel({ ...BASE_CLIENT, serviceStatus: "terminated" }, { today: TODAY }),
    ).toBeNull();
  });

  it("uses business days for replacement requests", () => {
    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, serviceStatus: "replacement_requested" },
        { today: TODAY },
      ),
    ).toBe("교체 요청 2 영업일 경과");
  });
});

describe("branch calendar years", () => {
  const narrowCalendar = createKrBusinessDayCalendar([], { version: "kr-db-test", supportedYears: [2026] });

  it("falls back to the built-in list for a date outside the branch calendar's years", () => {
    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, serviceStatus: "waiting", startDate: "2025-07-09" },
        { today: TODAY, calendar: narrowCalendar },
      ),
    ).toBe(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, serviceStatus: "waiting", startDate: "2025-07-09" },
        { today: TODAY },
      ),
    );
  });

  it("shows nothing instead of throwing when no calendar covers the date", () => {
    expect(
      getDashboardClientDueLabel(
        { ...BASE_CLIENT, serviceStatus: "waiting", startDate: "2019-07-09" },
        { today: TODAY, calendar: narrowCalendar },
      ),
    ).toBeNull();
  });
});

describe("client service days", () => {
  const saturdayClient = { allowSaturdayService: true };
  const friday = new Date(2026, 6, 10, 12, 0, 0);

  it("counts Saturday as a service day before the end date for a Saturday-enabled client", () => {
    // Ends Mon 07-13: a plain client is 1 business day away on Fri, a Saturday client 2 service days away.
    const ending = { ...BASE_CLIENT, endDate: "2026-07-13" };
    expect(getDashboardClientDueLabel({ ...ending, ...saturdayClient }, { today: friday })).toBe("서비스 종료 2 영업일 남음");
  });

  it("keeps the default client's labels unchanged", () => {
    expect(getDashboardClientDueLabel(BASE_CLIENT, { today: TODAY })).toBe("서비스 종료 7 영업일 남음");
    expect(
      getDashboardClientDueLabel({ ...BASE_CLIENT, allowSaturdayService: false, allowSundayService: false, allowHolidayService: false }, { today: TODAY }),
    ).toBe("서비스 종료 7 영업일 남음");
  });

  it("leaves replacement-request and waiting labels on the branch calendar", () => {
    expect(
      getDashboardClientDueLabel({ ...BASE_CLIENT, ...saturdayClient, serviceStatus: "replacement_requested" }, { today: TODAY }),
    ).toBe("교체 요청 2 영업일 경과");
    expect(
      getDashboardClientDueLabel({ ...BASE_CLIENT, ...saturdayClient, serviceStatus: "waiting", startDate: "2026-07-14" }, { today: TODAY }),
    ).toBe("서비스 시작 5 영업일 남음");
  });

  it("reuses one wrapped calendar per base calendar and policy", () => {
    const policy = { saturday: true, sunday: false, holiday: false };
    const first = calendarForServiceDays(BRANCH_CALENDAR, policy);
    expect(first).not.toBe(BRANCH_CALENDAR);
    expect(first.isBusinessDay("2026-07-11")).toBe(true);
    expect(calendarForServiceDays(BRANCH_CALENDAR, { ...policy })).toBe(first);
    expect(calendarForServiceDays(KR_BUILTIN_CALENDAR, policy)).not.toBe(first);
    expect(calendarForServiceDays(BRANCH_CALENDAR, { saturday: false, sunday: false, holiday: false })).toBe(BRANCH_CALENDAR);
  });
});

describe("service due labels from Friday", () => {
  const today = new Date("2026-06-12T03:00:00Z");

  it.each([
    ["2026-06-13", "서비스 시작 6/13(토)"],
    ["2026-06-13T00:00:00.000Z", "서비스 시작 6/13(토)"],
    ["2026-06-14", "서비스 시작 6/14(일)"],
    ["2026-06-12", "서비스 시작 오늘"],
    ["2026-06-15", "서비스 시작 1 영업일 남음"],
  ])("labels service starting on %s", (date, expected) => {
    expect(getServiceStartDueLabel(date, today, KR_BUILTIN_CALENDAR)).toBe(expected);
  });

  it.each([
    ["2026-06-13", "서비스 종료 6/13(토)"],
    ["2026-06-12", "서비스 종료 오늘"],
  ])("labels service ending on %s", (date, expected) => {
    expect(getServiceEndDueLabel(date, today, KR_BUILTIN_CALENDAR)).toBe(expected);
  });

  it("counts Saturday for clients with Saturday service", () => {
    const serviceDays = { saturday: true, sunday: false, holiday: false };
    expect(getServiceEndDueLabel("2026-06-13", today, KR_BUILTIN_CALENDAR, serviceDays)).toBe(
      "서비스 종료 1 영업일 남음",
    );
  });
});
