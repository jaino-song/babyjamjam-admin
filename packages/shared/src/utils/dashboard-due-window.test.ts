import {
    createKrBusinessDayCalendar,
    DEFAULT_SERVICE_DAY_POLICY,
    KR_BUILTIN_CALENDAR,
    UnsupportedKoreanHolidayYearError,
} from "./business-days";
import {
    calendarForServiceDays,
    dashboardFutureDateLabel,
    dashboardServiceEndDiff,
    dashboardServiceStartDiff,
    isServiceEndingWithinDueWindow,
    isServiceStartingWithinDueWindow,
    type DashboardDueWindowClient,
} from "./dashboard-due-window";

const wednesday = new Date("2026-06-10T03:00:00Z");
const thursday = new Date("2026-06-11T03:00:00Z");
const saturday = new Date("2026-06-13T03:00:00Z");
const sunday = new Date("2026-06-14T03:00:00Z");
const calendar = KR_BUILTIN_CALENDAR;

describe("isServiceEndingWithinDueWindow", () => {
    const cases: Array<[Date, string, DashboardDueWindowClient, number, boolean]> = [
        [wednesday, "2026-06-10", {}, 0, true],
        [wednesday, "2026-06-11", {}, 1, true],
        [wednesday, "2026-06-12", {}, 2, true],
        [wednesday, "2026-06-15", {}, 3, true],
        [wednesday, "2026-06-16", {}, 4, false],
        [wednesday, "2026-06-09", {}, -1, false],
        [saturday, "2026-06-15", {}, 1, true],
        [saturday, "2026-06-17", {}, 3, true],
        [saturday, "2026-06-18", {}, 4, false],
        [sunday, "2026-06-13", {}, -0, false],
        [thursday, "2026-06-16", {}, 3, true],
        [thursday, "2026-06-16", { allowSaturdayService: true }, 4, false],
        [thursday, "2026-06-16", { allowSundayService: true }, 4, false],
    ];

    it.each(cases)("from %s to %s with %j has diff %s and membership %s",
        (today, endDate, flags, diff, expected) => {
            const client = { serviceStatus: "active", endDate, ...flags };
            expect(Object.is(dashboardServiceEndDiff(client, today, calendar), diff)).toBe(true);
            expect(isServiceEndingWithinDueWindow(client, today, calendar)).toBe(expected);
        },
    );

    it("uses the branch holiday unless holiday service is allowed", () => {
        const branch = createKrBusinessDayCalendar(["2026-06-11"], { supportedYears: [2026] });
        const client = { serviceStatus: "active", endDate: "2026-06-16" };
        const holidayService = { ...client, allowHolidayService: true };

        expect(isServiceEndingWithinDueWindow(client, wednesday, calendar)).toBe(false);
        expect(dashboardServiceEndDiff(client, wednesday, branch)).toBe(3);
        expect(isServiceEndingWithinDueWindow(client, wednesday, branch)).toBe(true);
        expect(dashboardServiceEndDiff(holidayService, wednesday, branch)).toBe(4);
        expect(isServiceEndingWithinDueWindow(holidayService, wednesday, branch)).toBe(false);
    });

    it.each([
        { serviceStatus: "waiting" },
        { serviceStatus: "completed" },
        { serviceStatus: "terminated" },
        { serviceStatus: "replacement_requested" },
        { serviceStatus: null },
        {},
    ])("excludes non-active status %j", (status) => {
        const client = { ...status, endDate: "2026-06-11" };
        expect(isServiceEndingWithinDueWindow(client, wednesday, calendar)).toBe(false);
    });

    it.each([{ endDate: null }, {}, { endDate: "" }, { endDate: "not-a-date" }])(
        "excludes an absent or invalid end date %j",
        (date) => {
            const client = { serviceStatus: "active", ...date };
            expect(isServiceEndingWithinDueWindow(client, wednesday, calendar)).toBe(false);
        },
    );

    it("accepts a date without zero padding", () => {
        const client = { serviceStatus: "active", endDate: "2026-6-11" };
        expect(isServiceEndingWithinDueWindow(client, wednesday, calendar)).toBe(true);
    });

    it("uses the Korean date for today at a UTC day boundary", () => {
        const today = new Date("2026-06-09T15:30:00Z");
        const client = { serviceStatus: "active", endDate: "2026-06-15" };
        expect(dashboardServiceEndDiff(client, today, calendar)).toBe(3);
        expect(isServiceEndingWithinDueWindow(client, today, calendar)).toBe(true);
    });
});

describe("isServiceStartingWithinDueWindow", () => {
    it.each([
        ["2026-06-10", true],
        ["2026-06-11", true],
        ["2026-06-12", true],
        ["2026-06-15", true],
        ["2026-06-16", false],
        ["2026-06-09", false],
    ])("for a waiting client starting %s returns %s", (startDate, expected) => {
        const client = { serviceStatus: "waiting", startDate };
        expect(isServiceStartingWithinDueWindow(client, wednesday, calendar)).toBe(expected);
    });

    const statusCases: Array<[DashboardDueWindowClient, boolean]> = [
        [{ serviceStatus: "active" }, true],
        [{ serviceStatus: "replacement_requested" }, true],
        [{ serviceStatus: null }, true],
        [{}, true],
        [{ serviceStatus: "completed" }, false],
        [{ serviceStatus: "terminated" }, false],
    ];

    it.each(statusCases)("for status %j returns %s", (status, expected) => {
        const client = { ...status, startDate: "2026-06-11" };
        expect(isServiceStartingWithinDueWindow(client, wednesday, calendar)).toBe(expected);
    });

    it("uses the given calendar even if the client allows Saturday service", () => {
        const client = {
            serviceStatus: "waiting",
            startDate: "2026-06-16",
            allowSaturdayService: true,
        };
        expect(dashboardServiceStartDiff(client, thursday, calendar)).toBe(3);
        expect(isServiceStartingWithinDueWindow(client, thursday, calendar)).toBe(true);
    });

    it.each([{ startDate: null }, {}, { startDate: "" }, { startDate: "not-a-date" }])(
        "excludes an absent or invalid start date %j",
        (date) => {
            const client = { serviceStatus: "waiting", ...date };
            expect(isServiceStartingWithinDueWindow(client, wednesday, calendar)).toBe(false);
        },
    );
});

describe("dashboard service diffs", () => {
    it("counts three business days to the following Monday", () => {
        expect(dashboardServiceStartDiff({ startDate: "2026-06-15" }, wednesday, calendar)).toBe(3);
    });

    it("returns null for null dates", () => {
        expect(dashboardServiceStartDiff({ startDate: null }, wednesday, calendar)).toBeNull();
        expect(dashboardServiceEndDiff({ endDate: null }, wednesday, calendar)).toBeNull();
    });

    it("converts timestamp dates to Korean calendar days", () => {
        const timestamp = "2026-06-10T15:30:00Z";
        expect(dashboardServiceStartDiff({ startDate: timestamp }, wednesday, calendar)).toBe(1);
        expect(dashboardServiceEndDiff({ endDate: timestamp }, wednesday, calendar)).toBe(1);
    });

    it("treats null service-day flags as false", () => {
        const client = {
            endDate: "2026-06-16",
            allowSaturdayService: null,
            allowSundayService: null,
            allowHolidayService: null,
        };
        expect(dashboardServiceEndDiff(client, thursday, calendar)).toBe(3);
    });

    it("returns null for an invalid today", () => {
        const today = new Date(NaN);
        expect(dashboardServiceStartDiff({ startDate: "2026-06-11" }, today, calendar)).toBeNull();
        expect(dashboardServiceEndDiff({ endDate: "2026-06-11" }, today, calendar)).toBeNull();
    });
});

describe("dashboard calendar fallback", () => {
    const branch = createKrBusinessDayCalendar([], { supportedYears: [2026] });

    it("retries a date outside the branch calendar with the built-in calendar and the same policy", () => {
        const today = new Date("2026-12-31T03:00:00Z");
        const todayIso = "2026-12-31";
        const date = "2027-01-04";
        const saturdayService = { ...DEFAULT_SERVICE_DAY_POLICY, saturday: true };
        const start = { startDate: date };
        const end = { endDate: date, allowSaturdayService: true };

        expect(() => branch.assertSupportedYear(2027)).toThrow(UnsupportedKoreanHolidayYearError);

        const startDiff = calendar.diffBusinessDays(date, todayIso);
        const endDiff = calendar.withServiceDays(saturdayService).diffBusinessDays(date, todayIso);
        expect(startDiff).toBe(1);
        expect(endDiff).toBe(2);
        expect(dashboardServiceStartDiff(start, today, branch)).toBe(startDiff);
        expect(dashboardServiceEndDiff(end, today, branch)).toBe(endDiff);
    });

    it("returns null diffs and excludes dates outside both calendars", () => {
        const date = "2028-01-03";
        const client = { serviceStatus: "active", startDate: date, endDate: date };
        expect(() => calendar.assertSupportedYear(2028)).toThrow(UnsupportedKoreanHolidayYearError);

        for (const candidate of [branch, calendar]) {
            expect(dashboardServiceStartDiff(client, wednesday, candidate)).toBeNull();
            expect(dashboardServiceEndDiff(client, wednesday, candidate)).toBeNull();
            expect(isServiceStartingWithinDueWindow(client, wednesday, candidate)).toBe(false);
            expect(isServiceEndingWithinDueWindow(client, wednesday, candidate)).toBe(false);
        }
    });
});

describe("calendarForServiceDays", () => {
    it("preserves the base calendar under the default policy", () => {
        expect(calendarForServiceDays(calendar, DEFAULT_SERVICE_DAY_POLICY)).toBe(calendar);
    });

    it("caches a distinct calendar for each base calendar and non-default policy", () => {
        const saturdayService = { ...DEFAULT_SERVICE_DAY_POLICY, saturday: true };
        const sundayService = { ...DEFAULT_SERVICE_DAY_POLICY, sunday: true };
        const branch = createKrBusinessDayCalendar([], { supportedYears: [2026] });
        const wrapped = calendarForServiceDays(calendar, saturdayService);

        expect(wrapped).not.toBe(calendar);
        expect(calendarForServiceDays(calendar, { ...saturdayService })).toBe(wrapped);
        expect(calendarForServiceDays(calendar, sundayService)).not.toBe(wrapped);
        expect(calendarForServiceDays(branch, saturdayService)).not.toBe(wrapped);
    });
});

describe("dashboardFutureDateLabel", () => {
    const friday = new Date("2026-06-12T03:00:00Z");

    it.each([
        ["2026-06-13", "6/13(토)"],
        ["2026-06-13T00:00:00.000Z", "6/13(토)"],
        ["2026-6-13", "6/13(토)"],
        ["2026-06-14", "6/14(일)"],
        ["2026-06-15", "6/15(월)"],
        ["2026-12-25", "12/25(금)"],
        ["2026-06-12", null],
        ["2026-06-12T00:00:00.000Z", null],
        ["2026-06-11", null],
        [null, null],
        [undefined, null],
        ["", null],
        ["not-a-date", null],
        ["2026-06-31", null],
    ])("formats %j as %j from Friday", (dateValue, expected) => {
        expect(dashboardFutureDateLabel(dateValue, friday)).toBe(expected);
    });

    it("uses the calendar date in Korea after midnight there", () => {
        const today = new Date("2026-06-12T15:30:00Z");
        expect(dashboardFutureDateLabel("2026-06-13", today)).toBeNull();
        expect(dashboardFutureDateLabel("2026-06-14", today)).toBe("6/14(일)");
    });

    it("returns null for an invalid today", () => {
        expect(dashboardFutureDateLabel("2026-06-13", new Date(NaN))).toBeNull();
    });

    it("keeps a Saturday start in Friday's window with zero business days remaining", () => {
        const client = { serviceStatus: "waiting", startDate: "2026-06-13" };
        expect(dashboardServiceStartDiff({ startDate: client.startDate }, friday, calendar)).toBe(0);
        expect(isServiceStartingWithinDueWindow(client, friday, calendar)).toBe(true);
    });
});
