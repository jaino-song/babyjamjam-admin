import {
    resolveClientServiceState,
    SERVICE_RECORD_COMPLETION_RULE_START_DATE,
    type ClientCalendarDate,
    type ClientRecordCompletion,
    type ServiceStatusType,
} from "domain/value-objects/service-status.vo";

const NOON = new Date("2026-12-09T03:00:00.000Z");
const day = (monthDay: string) => new Date(`2026-${monthDay}T00:00:00.000Z`);

type Scenario = [
    name: string,
    stored: ServiceStatusType | null,
    start: string,
    end: string | null,
    confirmed: boolean,
    completion: ClientRecordCompletion,
    now: Date,
    ruleStart: ClientCalendarDate | null,
    status: ServiceStatusType,
    overdue: boolean,
];

describe("resolveClientServiceState", () => {
    const scenarios: Scenario[] = [
        ["flags open records after the end date", "active", "11-10", "12-05", true, "incomplete", NOON, null, "completed", true],
        ["completes closed records after the end date", "active", "11-10", "12-05", true, "complete", NOON, null, "completed", false],
        ["falls back to completed after the end date with no cases", "active", "11-10", "12-05", true, "none", NOON, null, "completed", false],
        ["keeps a stored completed client completed with overdue records", "completed", "11-10", "12-05", true, "incomplete", NOON, null, "completed", true],
        ["does not flag open records on the end date", "active", "11-10", "12-09", true, "incomplete", NOON, null, "active", false],
        ["completes closed records on the end date", "active", "11-10", "12-09", true, "complete", NOON, null, "completed", false],
        ["falls back to active on the end date with no cases", "active", "11-10", "12-09", true, "none", NOON, null, "active", false],
        ["completes closed records before the end date", "active", "11-10", "12-20", true, "complete", NOON, null, "completed", false],
        ["preserves waiting before the start date", "waiting", "12-10", "12-24", true, "complete", NOON, null, "waiting", false],
        ["preserves pre-booking without confirmation", null, "11-10", "12-05", false, "complete", NOON, null, "pre_booking", false],
        ["resolves to pre-booking without an end date", "active", "11-10", null, true, "incomplete", NOON, null, "pre_booking", false],
        ["preserves terminated without an overdue warning", "terminated", "11-10", "12-05", true, "incomplete", NOON, null, "terminated", false],
        ["preserves replacement requested even with closed records", "replacement_requested", "11-10", "12-05", true, "complete", NOON, null, "replacement_requested", false],
        ["uses dates for open records ending before D", "active", "11-02", "11-30", true, "incomplete", NOON, "2026-12-01", "completed", false],
        ["applies the rule when the end date equals D", "active", "11-02", "12-01", true, "incomplete", NOON, "2026-12-01", "completed", true],
        ["uses dates for closed records ending before D", "active", "11-02", "11-30", true, "complete", NOON, "2026-12-01", "completed", false],
        ["keeps a service ending before D active during service", "active", "11-02", "11-30", true, "incomplete", new Date("2026-11-20T03:00:00.000Z"), "2026-12-01", "active", false],
        ["uses dates for closed records ending before D during service", "active", "11-02", "11-30", true, "complete", new Date("2026-11-20T03:00:00.000Z"), "2026-12-01", "active", false],
        ["does not flag open records before midnight in Korea", "active", "11-10", "12-05", true, "incomplete", new Date("2026-12-05T14:30:00.000Z"), null, "active", false],
        ["flags open records after midnight in Korea", "active", "11-10", "12-05", true, "incomplete", new Date("2026-12-05T15:30:00.000Z"), null, "completed", true],
    ];

    it.each(scenarios)("%s", (_name, stored, start, end, confirmed, completion, now, ruleStart, status, overdue) => {
        const facts = {
            serviceStatus: stored,
            startDate: day(start),
            endDate: end === null ? null : day(end),
            bookingConfirmedAt: confirmed ? day("11-01") : null,
        };

        expect(resolveClientServiceState(facts, completion, now, ruleStart)).toEqual({
            status,
            serviceRecordOverdue: overdue,
        });
    });

    it("defaults to the exported rule-start date", () => {
        const facts = {
            serviceStatus: "active",
            startDate: day("11-10"),
            endDate: day("12-05"),
            bookingConfirmedAt: day("11-01"),
        };

        expect(SERVICE_RECORD_COMPLETION_RULE_START_DATE).toBe("2026-12-01");
        expect(resolveClientServiceState(facts, "incomplete", NOON)).toEqual(
            resolveClientServiceState(facts, "incomplete", NOON, SERVICE_RECORD_COMPLETION_RULE_START_DATE),
        );
    });

    it.each([
        ["11-30", "completed", false],
        ["12-01", "completed", true],
    ] as const)("resolves open records ending %s to %s with the default rule start", (end, status, serviceRecordOverdue) => {
        const facts = {
            serviceStatus: "active",
            startDate: day("11-10"),
            endDate: day(end),
            bookingConfirmedAt: day("11-01"),
        };
        const now = new Date("2026-12-10T03:00:00.000Z");

        expect(resolveClientServiceState(facts, "incomplete", now)).toEqual({ status, serviceRecordOverdue });
    });
});
