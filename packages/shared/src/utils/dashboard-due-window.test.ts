import { runInThisContext } from "node:vm";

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
    formatDashboardDueLabel,
    isServiceEndingWithinDueWindow,
    isServiceStartingWithinDueWindow,
    selectDashboardDueClients,
    type DashboardDueInfo,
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

    it("preserves the base calendar for a fresh all-false policy", () => {
        expect(calendarForServiceDays(calendar, { saturday: false, sunday: false, holiday: false }))
            .toBe(calendar);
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

    it("caches the holiday-only policy separately from the weekend policies", () => {
        const holidayService = { ...DEFAULT_SERVICE_DAY_POLICY, holiday: true };
        const holidayOnly = calendarForServiceDays(calendar, holidayService);
        const saturdayOnly = calendarForServiceDays(calendar, { ...DEFAULT_SERVICE_DAY_POLICY, saturday: true });
        const sundayOnly = calendarForServiceDays(calendar, { ...DEFAULT_SERVICE_DAY_POLICY, sunday: true });

        expect(holidayOnly).not.toBe(saturdayOnly);
        expect(holidayOnly).not.toBe(sundayOnly);
        expect(calendarForServiceDays(calendar, { ...holidayService })).toBe(holidayOnly);
    });

    it("keeps the all-true policy separate from each single-flag policy", () => {
        const allServiceDays = calendarForServiceDays(calendar, { saturday: true, sunday: true, holiday: true });

        for (const flag of ["saturday", "sunday", "holiday"] as const) {
            expect(allServiceDays).not.toBe(calendarForServiceDays(calendar, {
                ...DEFAULT_SERVICE_DAY_POLICY,
                [flag]: true,
            }));
        }
    });

    it("keeps all eight service-day policies distinct and reuses their calendars", () => {
        const policies = [
            { saturday: false, sunday: false, holiday: false },
            { saturday: false, sunday: false, holiday: true },
            { saturday: false, sunday: true, holiday: false },
            { saturday: false, sunday: true, holiday: true },
            { saturday: true, sunday: false, holiday: false },
            { saturday: true, sunday: false, holiday: true },
            { saturday: true, sunday: true, holiday: false },
            { saturday: true, sunday: true, holiday: true },
        ];

        const calendars = policies.map((policy) => calendarForServiceDays(calendar, policy));

        expect(calendars[0]).toBe(calendar);
        expect(new Set(calendars).size).toBe(8);
        policies.forEach((policy, index) => {
            expect(calendarForServiceDays(calendar, { ...policy })).toBe(calendars[index]);
        });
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
        ["2026-06-16", "6/16(화)"],
        ["2026-06-17", "6/17(수)"],
        ["2026-06-18", "6/18(목)"],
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

    it.each([
        {
            name: "dashboardFutureDateLabel",
            label: () => dashboardFutureDateLabel("2026-06-13", friday),
            expected: "6/13(토)",
        },
        {
            name: "formatDashboardDueLabel",
            label: () => formatDashboardDueLabel({
                group: "starting", date: "2026-06-13", businessDaysLeft: 0,
            }, "2026-06-12"),
            expected: "서비스 시작 6/13(토)",
        },
    ])("$name formats without local time accessors", ({ label, expected }) => {
        const accessors = ["getDay", "getDate", "getMonth", "getFullYear", "getHours", "getTimezoneOffset"] as const;
        const spies = accessors.map((accessor) => jest.spyOn(Date.prototype, accessor).mockImplementation(() => {
            throw new Error(`Unexpected local time accessor: ${accessor}`);
        }));

        let result;
        try {
            result = label();
        } finally {
            spies.forEach((spy) => spy.mockRestore());
        }
        expect(result).toBe(expected);
    });

    it("uses Korean dates and labels across process time zones", () => {
        // Jest's sandbox process has a copy of env. Only Node's env updates Date and Intl.
        const process = runInThisContext("process") as NodeJS.Process;
        const previousZone = process.env.TZ;
        const zones = [
            { zone: "America/Los_Angeles", day: 12, hour: 8 },
            { zone: "Pacific/Kiritimati", day: 13, hour: 5 },
        ];

        try {
            for (const { zone, day, hour } of zones) {
                process.env.TZ = zone;
                const today = new Date("2026-06-12T15:30:00Z");
                expect(today.getDate()).toBe(day);
                expect(today.getHours()).toBe(hour);

                expect(formatDashboardDueLabel({
                    group: "starting", date: "2026-06-13", businessDaysLeft: 0,
                }, "2026-06-12")).toBe("서비스 시작 6/13(토)");
                expect(formatDashboardDueLabel({
                    group: "ending", date: "2026-06-14", businessDaysLeft: 0,
                }, "2026-06-12")).toBe("서비스 종료 6/14(일)");
                expect(dashboardFutureDateLabel("2026-06-13T00:00:00.000Z", friday)).toBe("6/13(토)");
                expect(selectDashboardDueClients([], today, calendar).asOf).toBe("2026-06-13");
            }
        } finally {
            if (previousZone === undefined) {
                delete process.env.TZ;
            } else {
                process.env.TZ = previousZone;
            }
        }
    });

    it("restores the process time zone to Seoul", () => {
        expect(new Date("2026-06-12T15:30:00Z").getDate()).toBe(13);
        expect(new Date("2026-06-12T15:30:00Z").getHours()).toBe(0);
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

describe("selectDashboardDueClients", () => {
    const today = new Date("2026-12-01T15:30:00Z");
    const clients = [
        { id: 12, serviceStatus: "waiting", startDate: "2026-12-07T00:00:00.000Z", endDate: "2026-12-20" },
        { id: 11, serviceStatus: "waiting", startDate: "2026-12-04", endDate: "2026-12-18" },
        { id: 10, serviceStatus: "pre_booking", startDate: "2026-12-03", endDate: null },
        { id: 9, serviceStatus: "active", startDate: "2026-12-02", endDate: "2026-12-04" },
        { id: 8, serviceStatus: "active", startDate: "2026-12-02", endDate: "2026-12-30" },
        { id: 7, serviceStatus: "waiting", startDate: "2026-12-08", endDate: "2026-12-22" },
        { id: 6, serviceStatus: "active", startDate: "2026-11-20", endDate: "2026-12-07" },
        {
            id: 5,
            serviceStatus: "active",
            startDate: "2026-11-20",
            endDate: "2026-12-07",
            allowSaturdayService: true,
        },
        { id: 4, serviceStatus: "active", startDate: "2026-11-20", endDate: "2026-12-05" },
        { id: 3, serviceStatus: "completed", startDate: "2026-11-10", endDate: "2026-12-01" },
        { id: 2, serviceStatus: "terminated", startDate: "2026-12-03", endDate: "2026-12-17" },
        { id: 1, serviceStatus: "waiting", startDate: "2026-12-01", endDate: "2026-12-15" },
    ];

    it("selects each group with its normalized dates, ordered by date and id", () => {
        const before = structuredClone(clients);
        const selection = selectDashboardDueClients(clients, today, calendar);

        expect(selection.asOf).toBe("2026-12-02");
        expect(selection.starting.map(({ client }) => client.id)).toEqual([8, 9, 10, 11, 12]);
        expect(selection.ending.map(({ client }) => client.id)).toEqual([4, 6]);
        expect(selection.starting.map(({ due }) => due)).toEqual([
            { group: "starting", date: "2026-12-02", businessDaysLeft: 0 },
            { group: "starting", date: "2026-12-02", businessDaysLeft: 0 },
            { group: "starting", date: "2026-12-03", businessDaysLeft: 1 },
            { group: "starting", date: "2026-12-04", businessDaysLeft: 2 },
            { group: "starting", date: "2026-12-07", businessDaysLeft: 3 },
        ]);
        expect(selection.ending.map(({ due }) => due)).toEqual([
            { group: "ending", date: "2026-12-05", businessDaysLeft: 2 },
            { group: "ending", date: "2026-12-07", businessDaysLeft: 3 },
        ]);
        for (const { client } of [...selection.starting, ...selection.ending]) {
            expect(client).toBe(clients.find(({ id }) => id === client.id));
        }
        expect(clients).toEqual(before);
    });

    it("uses Saturday service for listed end counts and default service days for start counts", () => {
        const { asOf, starting, ending } = selectDashboardDueClients([
            {
                id: 1,
                serviceStatus: "active",
                startDate: "2026-11-20",
                endDate: "2026-12-07",
                allowSaturdayService: true,
            },
            {
                id: 2,
                serviceStatus: "waiting",
                startDate: "2026-12-07",
                endDate: "2026-12-20",
                allowSaturdayService: true,
            },
        ], new Date("2026-12-02T15:30:00Z"), calendar);

        expect(ending.map(({ client, due }) => ({ id: client.id, due }))).toEqual([
            { id: 1, due: { group: "ending", date: "2026-12-07", businessDaysLeft: 3 } },
        ]);
        expect(starting.map(({ client, due }) => ({ id: client.id, due }))).toEqual([
            { id: 2, due: { group: "starting", date: "2026-12-07", businessDaysLeft: 2 } },
        ]);
        expect(formatDashboardDueLabel(ending[0].due, asOf)).toBe("서비스 종료 3 영업일 남음");
        expect(formatDashboardDueLabel(starting[0].due, asOf)).toBe("서비스 시작 2 영업일 남음");
    });

    it("sorts each group by date when date and id orders disagree", () => {
        const { starting } = selectDashboardDueClients([
            { id: 1, serviceStatus: "waiting", startDate: "2026-12-04", endDate: "2026-12-20" },
            { id: 2, serviceStatus: "waiting", startDate: "2026-12-03", endDate: "2026-12-20" },
        ], today, calendar);
        const { ending } = selectDashboardDueClients([
            { id: 1, serviceStatus: "active", startDate: "2026-11-20", endDate: "2026-12-07" },
            { id: 2, serviceStatus: "active", startDate: "2026-11-20", endDate: "2026-12-04" },
        ], today, calendar);

        expect({
            starting: starting.map(({ client }) => client.id),
            ending: ending.map(({ client }) => client.id),
        }).toEqual({ starting: [2, 1], ending: [2, 1] });
    });

    it("keeps the first client with a duplicate id even if a later entry would end service", () => {
        const first = clients[1];
        const second = { ...first, serviceStatus: "active", startDate: "2026-11-20", endDate: "2026-12-03" };
        const selection = selectDashboardDueClients([first, second], today, calendar);

        expect(selection.starting).toHaveLength(1);
        expect(selection.starting[0].client).toBe(first);
        expect(selection.ending).toEqual([]);
    });

    it("ignores a later duplicate even when the first client is outside the window", () => {
        const first = clients[1];
        const selection = selectDashboardDueClients(
            [{ ...first, startDate: "2026-12-08" }, first],
            today,
            calendar,
        );
        expect(selection.starting).toEqual([]);
        expect(selection.ending).toEqual([]);
    });

    it("counts days with the supplied branch holiday calendar", () => {
        const branch = createKrBusinessDayCalendar(["2026-12-03"], { supportedYears: [2026, 2027] });
        const { starting } = selectDashboardDueClients(clients, today, branch);

        expect(starting.find(({ client }) => client.id === 7)?.due).toEqual({
            group: "starting", date: "2026-12-08", businessDaysLeft: 3,
        });
        expect(starting.find(({ client }) => client.id === 11)?.due).toEqual({
            group: "starting", date: "2026-12-04", businessDaysLeft: 1,
        });
        expect(starting.find(({ client }) => client.id === 12)?.due).toEqual({
            group: "starting", date: "2026-12-07", businessDaysLeft: 2,
        });
    });

    it("returns an empty selection for an invalid date", () => {
        expect(selectDashboardDueClients(clients, new Date(NaN), calendar)).toEqual({
            asOf: "", starting: [], ending: [],
        });
    });

    it("keeps the Korean date when there are no clients", () => {
        expect(selectDashboardDueClients([], today, calendar)).toEqual({
            asOf: "2026-12-02", starting: [], ending: [],
        });
    });
});

describe("formatDashboardDueLabel", () => {
    const cases: Array<[DashboardDueInfo, string, string]> = [
        [{ group: "starting", date: "2026-12-04", businessDaysLeft: 2 }, "2026-12-02", "서비스 시작 2 영업일 남음"],
        [{ group: "starting", date: "2026-12-02", businessDaysLeft: 0 }, "2026-12-02", "서비스 시작 오늘"],
        [{ group: "starting", date: "2026-06-13", businessDaysLeft: 0 }, "2026-06-12", "서비스 시작 6/13(토)"],
        [{ group: "starting", date: "2026-06-14", businessDaysLeft: 0 }, "2026-06-12", "서비스 시작 6/14(일)"],
        [{ group: "ending", date: "2026-12-07", businessDaysLeft: 3 }, "2026-12-02", "서비스 종료 3 영업일 남음"],
        [{ group: "ending", date: "2026-12-02", businessDaysLeft: 0 }, "2026-12-02", "서비스 종료 오늘"],
        [{ group: "ending", date: "2026-06-13", businessDaysLeft: 0 }, "2026-06-12", "서비스 종료 6/13(토)"],
        [{ group: "ending", date: "2026-12-01", businessDaysLeft: -1 }, "2026-12-02", "서비스 종료 1 영업일 경과"],
        [{ group: "starting", date: "not-a-date", businessDaysLeft: 0 }, "2026-12-02", "서비스 시작 오늘"],
        [{ group: "starting", date: "2026-06-13", businessDaysLeft: 0 }, "", "서비스 시작 오늘"],
        [{ group: "starting", date: "2026-06-13", businessDaysLeft: 0 }, "2026-06-31", "서비스 시작 오늘"],
        [{ group: "starting", date: "2026-06-31", businessDaysLeft: 0 }, "2026-06-12", "서비스 시작 오늘"],
        [{ group: "starting", date: "2026-6-13", businessDaysLeft: 0 }, "2026-06-12", "서비스 시작 오늘"],
        [{ group: "ending", date: "2026-06-11", businessDaysLeft: 0 }, "2026-06-12", "서비스 종료 오늘"],
    ];

    it.each(cases)("formats %j as of %s as %s", (due, asOf, expected) => {
        expect(formatDashboardDueLabel(due, asOf)).toBe(expected);
    });

    it("formats a Saturday start using Friday's selection date", () => {
        const today = new Date("2026-06-12T03:00:00Z");
        const client = { id: 1, serviceStatus: "waiting", startDate: "2026-06-13" };
        const { asOf, starting } = selectDashboardDueClients([client], today, calendar);

        expect(starting).toHaveLength(1);
        expect(formatDashboardDueLabel(starting[0].due, asOf)).toBe("서비스 시작 6/13(토)");
    });
});
