import {
    isMissedDay,
    missedDaysBefore,
    type MissedDayCase,
    type MissedDayInput,
} from "application/policies/service-record-missed-day.policy";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

// December 2026: the 1st is a Tuesday; the 12th and 13th are a weekend; the 25th is a public holiday.
const weekdays = KR_BUILTIN_CALENDAR;
const saturdayServed = KR_BUILTIN_CALENDAR.withServiceDays({ saturday: true, sunday: false, holiday: false });

function record(overrides: Partial<MissedDayCase> = {}): MissedDayCase {
    return {
        caseId: "case-a", startDate: "2026-12-01", endDate: "2026-12-31", required: 20, submittedDates: [], ...overrides,
    };
}

function input(overrides: Partial<MissedDayInput> = {}, calendar = weekdays): MissedDayInput {
    return {
        cases: [record()],
        assignmentStartDate: "2026-12-01",
        assignmentEndDate: "2026-12-31",
        isServiceDay: (date) => calendar.isBusinessDay(date),
        ...overrides,
    };
}

describe("service record missed day policy", () => {
    it("a service day with no submitted record is missed", () => {
        expect(isMissedDay(input(), "2026-12-10")).toBe(true);
    });

    it("a day with a submitted record is not missed", () => {
        expect(isMissedDay(input({ cases: [record({ submittedDates: ["2026-12-10"] })] }), "2026-12-10")).toBe(false);
    });

    it.each([["a Saturday", "2026-12-12"], ["a Sunday", "2026-12-13"], ["a public holiday", "2026-12-25"]])(
        "%s is not a service day for a weekday client",
        (_name, day) => {
            expect(isMissedDay(input(), day)).toBe(false);
        },
    );

    it("a Saturday is counted for a client who is served on Saturdays", () => {
        expect(isMissedDay(input({}, saturdayServed), "2026-12-12")).toBe(true);
        expect(isMissedDay(input({}, saturdayServed), "2026-12-13")).toBe(false);
    });

    it("a day outside the case period is not missed", () => {
        const only = input({ cases: [record({ startDate: "2026-12-07", endDate: "2026-12-11" })] });
        expect(isMissedDay(only, "2026-12-04")).toBe(false);
        expect(isMissedDay(only, "2026-12-14")).toBe(false);
        expect(isMissedDay(only, "2026-12-08")).toBe(true);
    });

    it("a day outside the assignment range is not missed", () => {
        const only = input({ assignmentStartDate: "2026-12-08", assignmentEndDate: "2026-12-10" });
        expect(isMissedDay(only, "2026-12-07")).toBe(false);
        expect(isMissedDay(only, "2026-12-11")).toBe(false);
        expect(isMissedDay(only, "2026-12-09")).toBe(true);
    });

    it("a case that already has the required number of submitted days has nothing missing", () => {
        const done = input({ cases: [record({ required: 2, submittedDates: ["2026-12-01", "2026-12-02"] })] });
        expect(isMissedDay(done, "2026-12-10")).toBe(false);
        expect(missedDaysBefore(done, "2026-12-11")).toEqual([]);
    });

    it("a case with no required count or no period is not evaluated", () => {
        expect(isMissedDay(input({ cases: [record({ required: null })] }), "2026-12-10")).toBe(false);
        expect(isMissedDay(input({ cases: [record({ required: 0 })] }), "2026-12-10")).toBe(false);
        expect(isMissedDay(input({ cases: [record({ startDate: null })] }), "2026-12-10")).toBe(false);
        expect(isMissedDay(input({ cases: [record({ endDate: null })] }), "2026-12-10")).toBe(false);
    });

    it("a case with no baby yet is evaluated like any other", () => {
        // The unit carries no baby fact at all: only the case's period, count and records.
        expect(isMissedDay(input({ cases: [record({ caseId: "case-no-baby" })] }), "2026-12-10")).toBe(true);
    });

    it("twins with one caregiver: a day is missed when either baby has no record", () => {
        const twins = input({ cases: [
            record({ caseId: "baby-1", submittedDates: ["2026-12-10"] }),
            record({ caseId: "baby-2", submittedDates: [] }),
        ] });
        expect(isMissedDay(twins, "2026-12-10")).toBe(true);
        const both = input({ cases: [
            record({ caseId: "baby-1", submittedDates: ["2026-12-10"] }),
            record({ caseId: "baby-2", submittedDates: ["2026-12-10"] }),
        ] });
        expect(isMissedDay(both, "2026-12-10")).toBe(false);
    });

    it("lists the missed days before today, oldest first, skipping non-service days and days with a record", () => {
        const some = input({ cases: [record({ submittedDates: ["2026-12-02"] })] });
        expect(missedDaysBefore(some, "2026-12-08")).toEqual(["2026-12-01", "2026-12-03", "2026-12-04", "2026-12-07"]);
    });

    it("never lists today or later", () => {
        expect(missedDaysBefore(input(), "2026-12-01")).toEqual([]);
        expect(missedDaysBefore(input(), "2026-12-02")).toEqual(["2026-12-01"]);
    });

    it("does not list days after the assignment or case end", () => {
        const short = input({ cases: [record({ endDate: "2026-12-03" })], assignmentEndDate: "2026-12-31" });
        expect(missedDaysBefore(short, "2026-12-20")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
        const shortAssignment = input({ assignmentEndDate: "2026-12-02" });
        expect(missedDaysBefore(shortAssignment, "2026-12-20")).toEqual(["2026-12-01", "2026-12-02"]);
    });

    it("lists nothing when no case is evaluated", () => {
        expect(missedDaysBefore(input({ cases: [] }), "2026-12-20")).toEqual([]);
        expect(missedDaysBefore(input({ cases: [record({ required: null })] }), "2026-12-20")).toEqual([]);
    });
});
