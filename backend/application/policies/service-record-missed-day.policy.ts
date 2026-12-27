/**
 * Which service days of a caregiver unit still have no submitted record.
 *
 * A unit is one current assignment and one of its caregivers; its cases are the open countable
 * record cases that caregiver answers for. Everything here is pure: the caller reads the rows,
 * decides what counts as a submitted day and supplies the client's own service calendar.
 *
 * Dates are `YYYY-MM-DD` Korea calendar dates.
 */

export interface MissedDayCase {
    caseId: string;
    /** The case period, inclusive. A case without a period has no service day. */
    startDate: string | null;
    endDate: string | null;
    /** The number of days the case requires (the completion check's N). Null or zero: nothing is evaluated. */
    required: number | null;
    /**
     * The service date of every record the completion check counts as a day of this case and
     * that has been submitted: one entry per record row.
     */
    submittedDates: readonly string[];
}

export interface MissedDayInput {
    cases: readonly MissedDayCase[];
    /** The assignment's date range, inclusive. */
    assignmentStartDate: string;
    assignmentEndDate: string;
    /** The client's own service calendar: the branch calendar narrowed by the client's service days. */
    isServiceDay: (date: string) => boolean;
}

/** A case that already has the number of submitted days it requires has nothing missing. */
function hasRequiredDays(record: MissedDayCase): boolean {
    return record.required !== null && record.required > 0 && record.submittedDates.length >= record.required;
}

function isEvaluated(record: MissedDayCase): record is MissedDayCase & { startDate: string; endDate: string } {
    return record.startDate !== null && record.endDate !== null
        && record.required !== null && record.required > 0 && !hasRequiredDays(record);
}

function lacksRecord(record: MissedDayCase, day: string): boolean {
    return isEvaluated(record)
        && day >= record.startDate && day <= record.endDate
        && !record.submittedDates.includes(day);
}

/** Is `day` a service day inside the assignment on which at least one case of the unit has no submitted record? */
export function isMissedDay(input: MissedDayInput, day: string): boolean {
    if (day < input.assignmentStartDate || day > input.assignmentEndDate) return false;
    if (!input.cases.some((record) => lacksRecord(record, day))) return false;
    return input.isServiceDay(day);
}

function addDays(date: string, days: number): string {
    const moved = new Date(`${date}T00:00:00Z`);
    moved.setUTCDate(moved.getUTCDate() + days);
    return moved.toISOString().slice(0, 10);
}

/** The missed days strictly before `today`, oldest first. */
export function missedDaysBefore(input: MissedDayInput, today: string): string[] {
    const starts = input.cases.filter(isEvaluated).map(({ startDate }) => startDate);
    const ends = input.cases.filter(isEvaluated).map(({ endDate }) => endDate);
    if (starts.length === 0) return [];
    const first = [input.assignmentStartDate, [...starts].sort()[0]!].sort().pop()!;
    const lastBeforeToday = addDays(today, -1);
    const last = [input.assignmentEndDate, [...ends].sort().pop()!, lastBeforeToday].sort()[0]!;

    const missed: string[] = [];
    for (let day = first; day <= last; day = addDays(day, 1)) {
        if (isMissedDay(input, day)) missed.push(day);
    }
    return missed;
}
