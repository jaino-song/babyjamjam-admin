import { buildCalendarFromHolidayYears } from "@babyjamjam/shared/utils/holiday-calendar";
import {
    previousBusinessDay,
    shiftServiceRecordScheduleSuffix,
} from "@babyjamjam/shared/utils/service-record-schedule";

import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import {
    getServiceDateShiftBusinessDays,
    isDayButtonDisabled,
    isServiceDateMismatch,
    legacyDefaultServiceDate,
    normalizeServiceRecordLinkToken,
    serviceRecordCalendarYears,
} from "@/lib/service-records/page-helpers";

describe("isServiceDateMismatch", () => {
    it("detects when the service date differs from today", () => {
        expect(isServiceDateMismatch("2026-07-14", "2026-07-15")).toBe(true);
    });

    it("does not flag today's service date", () => {
        expect(isServiceDateMismatch("2026-07-15", "2026-07-15")).toBe(false);
    });
});

describe("isDayButtonDisabled", () => {
    it("keeps a completed day clickable before record finalization", () => {
        expect(isDayButtonDisabled({ done: true, open: false, isRecordFinalized: false })).toBe(false);
    });

    it("disables every day after record finalization", () => {
        expect(isDayButtonDisabled({ done: true, open: false, isRecordFinalized: true })).toBe(true);
        expect(isDayButtonDisabled({ done: false, open: true, isRecordFinalized: true })).toBe(true);
    });
});

describe("getServiceDateShiftBusinessDays", () => {
    it("counts a two-business-day shift", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2026-08-28", KR_BUILTIN_CALENDAR)).toBe(2);
    });

    it("counts a one-business-day shift", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2026-08-27", KR_BUILTIN_CALENDAR)).toBe(1);
    });

    it("returns zero for the same date", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2026-08-26", KR_BUILTIN_CALENDAR)).toBe(0);
    });

    it("counts a one-business-day shift across a weekend", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-28", "2026-08-31", KR_BUILTIN_CALENDAR)).toBe(1);
    });

    it("returns null when the target date falls in an unsupported holiday-calendar year", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2030-07-15", KR_BUILTIN_CALENDAR)).toBeNull();
    });

    it("returns null for an invalid ISO date", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "not-a-date", KR_BUILTIN_CALENDAR)).toBeNull();
    });
});

describe("getServiceDateShiftBusinessDays parity with shiftServiceRecordScheduleSuffix", () => {
    // 2026-08-29 is a Saturday, 08-30 a Sunday; 2026-09-25 is a Chuseok holiday (Friday).
    const cases: Array<{ name: string; expected: string; next: string; shift: number }> = [
        { name: "a normal weekday shift", expected: "2026-08-26", next: "2026-08-28", shift: 2 },
        { name: "an expected Sunday moved to Monday", expected: "2026-08-30", next: "2026-08-31", shift: 1 },
        { name: "an expected Saturday moved to Sunday", expected: "2026-08-29", next: "2026-08-30", shift: 0 },
        { name: "an expected holiday exception moved to the next business day", expected: "2026-09-25", next: "2026-09-28", shift: 1 },
        { name: "a target that is itself a holiday", expected: "2026-09-23", next: "2026-09-25", shift: 0 },
        { name: "a backward shift", expected: "2026-08-28", next: "2026-08-26", shift: -2 },
    ];

    it.each(cases)("$name", ({ expected, next, shift }) => {
        const original = KR_BUILTIN_CALENDAR.isBusinessDay(expected)
            ? expected
            : previousBusinessDay(expected, KR_BUILTIN_CALENDAR);
        const vector = [{
            sessionIndex: 1,
            serviceDate: expected,
            originalDate: original,
            assignmentId: "assignment-1",
            scheduleId: 1,
            employeeId: 1,
            provenanceVersion: "v1",
        }];
        const backend = shiftServiceRecordScheduleSuffix(
            vector,
            1,
            next,
            KR_BUILTIN_CALENDAR,
            { allowNonBusinessDay: true },
        ).deltaBusinessDays;

        // `+ 0` folds the backend's -0 (a backward span without business days) into 0.
        expect(backend + 0).toBe(shift);
        expect(getServiceDateShiftBusinessDays(expected, next, KR_BUILTIN_CALENDAR)).toBe(backend + 0);
    });
});

// A branch calendar for 2026 whose only holiday is 2026-08-27 (a branch-added day off).
const branchCalendar = buildCalendarFromHolidayYears([
    { year: 2026, revision: 3, supported: true, holidays: [{ date: "2026-08-27", name: "지점 휴무" }] },
]);

describe("getServiceDateShiftBusinessDays with a branch calendar", () => {
    it("counts a branch-added holiday as a non-business day", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2026-08-28", KR_BUILTIN_CALENDAR)).toBe(2);
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2026-08-28", branchCalendar)).toBe(1);
    });

    it("returns null for a year the branch calendar does not cover", () => {
        expect(getServiceDateShiftBusinessDays("2026-08-26", "2027-01-05", branchCalendar)).toBeNull();
    });
});

describe("legacyDefaultServiceDate", () => {
    const ctx = { startDate: "2026-08-26", sessions: [] };

    it("chains one business day per session on the given calendar", () => {
        expect(legacyDefaultServiceDate(ctx, 2, KR_BUILTIN_CALENDAR, "2026-08-26")).toBe("2026-08-27");
        expect(legacyDefaultServiceDate(ctx, 2, branchCalendar, "2026-08-26")).toBe("2026-08-28");
    });

    it("lets an existing row's date shift every later default", () => {
        const withRow = { startDate: "2026-08-26", sessions: [{ sessionIndex: 1, serviceDate: "2026-08-28T00:00:00.000Z" }] };
        expect(legacyDefaultServiceDate(withRow, 2, branchCalendar, "2026-08-26")).toBe("2026-08-31");
    });

    it("returns an empty string instead of throwing when the chain leaves the covered years", () => {
        expect(legacyDefaultServiceDate({ startDate: "2027-03-02", sessions: [] }, 1, branchCalendar, "2026-08-26")).toBe("");
    });

    describe("with the client's service days", () => {
        // 2026-12-14 is a Monday.
        const weekCtx = { startDate: "2026-12-14", sessions: [] };
        const saturdayOn = KR_BUILTIN_CALENDAR.withServiceDays({ saturday: true, sunday: false, holiday: false });

        it("is unchanged by an all-off policy", () => {
            const allOff = KR_BUILTIN_CALENDAR.withServiceDays({ saturday: false, sunday: false, holiday: false });
            for (const day of [1, 5, 6, 7, 10]) {
                expect(legacyDefaultServiceDate(weekCtx, day, allOff, "2026-12-14"))
                    .toBe(legacyDefaultServiceDate(weekCtx, day, KR_BUILTIN_CALENDAR, "2026-12-14"));
            }
            expect(legacyDefaultServiceDate(weekCtx, 6, KR_BUILTIN_CALENDAR, "2026-12-14")).toBe("2026-12-21");
        });

        it("lands a later session on a Saturday when Saturday service is on", () => {
            expect(legacyDefaultServiceDate(weekCtx, 5, saturdayOn, "2026-12-14")).toBe("2026-12-18");
            expect(legacyDefaultServiceDate(weekCtx, 6, saturdayOn, "2026-12-14")).toBe("2026-12-19");
            expect(legacyDefaultServiceDate(weekCtx, 7, saturdayOn, "2026-12-14")).toBe("2026-12-21");
        });

        it("starts on a Saturday start date only when Saturday service is on", () => {
            const satStart = { startDate: "2026-12-19", sessions: [] };
            expect(legacyDefaultServiceDate(satStart, 1, KR_BUILTIN_CALENDAR, "2026-12-14")).toBe("2026-12-21");
            expect(legacyDefaultServiceDate(satStart, 1, saturdayOn, "2026-12-14")).toBe("2026-12-19");
        });
    });
});

describe("serviceRecordCalendarYears", () => {
    it("covers previous/current/next year plus the years of the case's dates", () => {
        expect(serviceRecordCalendarYears(
            {
                startDate: "2024-12-30",
                sessions: [{ sessionIndex: 1, serviceDate: "2024-12-30T00:00:00.000Z" }],
                plannedSessionDates: [{ serviceDate: "2025-01-02" }],
            },
            "2026-08-26",
        )).toEqual([2024, 2025, 2026, 2027]);
    });

    it("drops years outside the endpoint's accepted range", () => {
        expect(serviceRecordCalendarYears({ startDate: "1999-01-01" }, "2026-08-26")).toEqual([2000, 2025, 2026, 2027]);
    });

    it("falls back to the three-year window without a context", () => {
        expect(serviceRecordCalendarYears(null, "2026-08-26")).toEqual([2025, 2026, 2027]);
    });
});

describe("normalizeServiceRecordLinkToken", () => {
    const CLEAN = "efl_zf9vPyJ8k4BV7GrsAUS604yYxXcR2JywbdxWj1VOuCg";

    it("leaves a clean token unchanged", () => {
        expect(CLEAN).toHaveLength(47);
        expect(normalizeServiceRecordLinkToken(CLEAN)).toBe(CLEAN);
    });

    it.each(["", "홈", "%ED%99%88", "%E0%A4%A", "-trailing"])(
        "round-trips a 47-character bundle token with suffix %j",
        (suffix) => {
            const payload = Buffer.alloc(26, 7).toString("base64url");
            expect(payload).toHaveLength(35);
            const bundle = `efl_bundle__${payload}`;
            expect(bundle).toHaveLength(47);
            expect(normalizeServiceRecordLinkToken(`${bundle}${suffix}`)).toBe(bundle);
        },
    );

    it("drops a percent-encoded Korean suffix", () => {
        const raw = `${CLEAN}%ED%99%88%EA%B3%A0%EA%B0%9D%EB%A9%94%EC%8B%9C%EC%A7%80%EA%B3%84%EC%95%BD%EC%A0%84%EC%B2%B4`;
        expect(normalizeServiceRecordLinkToken(raw)).toBe(CLEAN);
    });

    it("drops a raw (already decoded) suffix", () => {
        expect(normalizeServiceRecordLinkToken(`${CLEAN}홈고객메시지계약전체`)).toBe(CLEAN);
    });

    it("does not alter a legacy token that does not start with efl_", () => {
        const legacy = "AbCdEf0123456789-legacy_token%ED%99%88";
        expect(normalizeServiceRecordLinkToken(legacy)).toBe(legacy);
    });

    it("does not alter a short or garbage efl_ value", () => {
        expect(normalizeServiceRecordLinkToken("efl_x")).toBe("efl_x");
        expect(normalizeServiceRecordLinkToken(`efl_${"a".repeat(42)}%ED%99%88`)).toBe(`efl_${"a".repeat(42)}%ED%99%88`);
    });

    it("falls back to the raw value when decoding fails", () => {
        expect(normalizeServiceRecordLinkToken("efl_%E0%A4%A")).toBe("efl_%E0%A4%A");
        // A malformed escape after a complete token still yields the clean token from the raw value.
        expect(normalizeServiceRecordLinkToken(`${CLEAN}%E0%A4%A`)).toBe(CLEAN);
    });
});
