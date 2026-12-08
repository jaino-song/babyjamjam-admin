"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.KR_BUILTIN_CALENDAR = exports.DEFAULT_SERVICE_DAY_POLICY = exports.UnsupportedKoreanHolidayYearError = exports.KR_BUILTIN_HOLIDAYS = exports.KR_HOLIDAYS = exports.KOREAN_HOLIDAYS = exports.KOREAN_HOLIDAY_CALENDAR = exports.KOREAN_HOLIDAY_CALENDAR_VERSION = void 0;
exports.getKoreanHolidays = getKoreanHolidays;
exports.assertSupportedKoreanHolidayYear = assertSupportedKoreanHolidayYear;
exports.isoDateInKorea = isoDateInKorea;
exports.createKrBusinessDayCalendar = createKrBusinessDayCalendar;
exports.isBusinessDayKr = isBusinessDayKr;
exports.diffBusinessDaysKr = diffBusinessDaysKr;
exports.calcEndDateBusinessDays = calcEndDateBusinessDays;
exports.calcStartDateBusinessDays = calcStartDateBusinessDays;
exports.nextBusinessDayKr = nextBusinessDayKr;
exports.addBusinessDaysKr = addBusinessDaysKr;
exports.shiftBusinessDaysKr = shiftBusinessDaysKr;
exports.countBusinessDaysKr = countBusinessDaysKr;
/**
 * Versioned Korean holiday calendar used by every business-day consumer.
 *
 * A calendar year is deliberately either present here or unsupported. Falling
 * back to weekdays-only for an unknown year changes contractual durations and
 * is therefore unsafe. Add a complete year and bump the version before that
 * year is used in production.
 */
exports.KOREAN_HOLIDAY_CALENDAR_VERSION = "kr-public-holidays-2024-2027.v2";
exports.KOREAN_HOLIDAY_CALENDAR = {
    // 2024
    2024: [
        "2024-01-01", // New Year's Day
        "2024-02-09", "2024-02-10", "2024-02-11", "2024-02-12", // Seollal + substitute
        "2024-03-01", // Independence Movement Day
        "2024-04-10", // 22nd National Assembly election
        "2024-05-01", // Labor Day
        "2024-05-05", "2024-05-06", // Children's Day + substitute
        "2024-05-15", // Buddha's Birthday
        "2024-06-06", // Memorial Day
        "2024-08-15", // Liberation Day
        "2024-09-16", "2024-09-17", "2024-09-18", // Chuseok
        "2024-10-01", // Temporary public holiday
        "2024-10-03", // National Foundation Day
        "2024-10-09", // Hangeul Day
        "2024-12-25", // Christmas
    ],
    // 2025
    2025: [
        "2025-01-01", // New Year's Day
        "2025-01-27", // Temporary public holiday before Seollal
        "2025-01-28", "2025-01-29", "2025-01-30", // Seollal
        "2025-03-01", "2025-03-03", // Independence Movement Day + substitute
        "2025-05-01", // Labor Day
        "2025-05-05", "2025-05-06", // Children's Day/Buddha's Birthday + substitute
        "2025-06-03", // Presidential election
        "2025-06-06", // Memorial Day
        "2025-08-15", // Liberation Day
        "2025-10-03", // National Foundation Day
        "2025-10-05", "2025-10-06", "2025-10-07", "2025-10-08", // Chuseok + substitute
        "2025-10-09", // Hangeul Day
        "2025-12-25", // Christmas
    ],
    // 2026
    2026: [
        "2026-01-01", // New Year's Day
        "2026-02-16", "2026-02-17", "2026-02-18", // Seollal
        "2026-03-01", // Independence Movement Day
        "2026-03-02", // substitute holiday
        "2026-05-01", // Labor Day
        "2026-05-05", // Children's Day
        "2026-05-24", "2026-05-25", // Buddha's Birthday + substitute
        "2026-06-03", // local elections
        "2026-06-06", // Memorial Day
        "2026-07-17", // Constitution Day
        "2026-08-15", // Liberation Day
        "2026-08-17", // substitute holiday
        "2026-09-24", "2026-09-25", "2026-09-26", // Chuseok
        "2026-10-03", "2026-10-05", // National Foundation Day + substitute
        "2026-10-09", // Hangeul Day
        "2026-12-25", // Christmas
    ],
    // 2027
    2027: [
        "2027-01-01", // New Year's Day
        "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", // Seollal + substitute
        "2027-03-01", // Independence Movement Day
        "2027-05-01", // Labor Day
        "2027-05-03", // Substitute holiday for Labor Day
        "2027-05-05", // Children's Day
        "2027-05-13", // Buddha's Birthday
        "2027-06-06", // Memorial Day
        "2027-07-17", // Constitution Day
        "2027-07-19", // Substitute holiday for Constitution Day
        "2027-08-15", "2027-08-16", // Liberation Day + substitute
        "2027-09-14", "2027-09-15", "2027-09-16", // Chuseok
        "2027-10-03", "2027-10-04", // National Foundation Day + substitute
        "2027-10-09", // Hangeul Day
        "2027-10-11", // Substitute holiday for Hangeul Day
        "2027-12-25", "2027-12-27", // Christmas + substitute
    ],
};
/** All dates in the authoritative calendar, useful for diagnostics and parity checks. */
exports.KOREAN_HOLIDAYS = new Set(Object.values(exports.KOREAN_HOLIDAY_CALENDAR).flat());
/**
 * Legacy 2026/2027 export retained for callers that only need the original
 * release window. It is derived from the authoritative calendar above (not a
 * second hand-maintained holiday list).
 */
exports.KR_HOLIDAYS = new Set([
    ...exports.KOREAN_HOLIDAY_CALENDAR[2026],
    ...exports.KOREAN_HOLIDAY_CALENDAR[2027],
]);
/** Sorted ISO dates of the built-in calendar, for building derived calendars. */
exports.KR_BUILTIN_HOLIDAYS = Object.values(exports.KOREAN_HOLIDAY_CALENDAR)
    .flat()
    .sort();
class UnsupportedKoreanHolidayYearError extends Error {
    constructor(year, version = exports.KOREAN_HOLIDAY_CALENDAR_VERSION) {
        super(`Korean holiday calendar does not support year ${year} (version ${version})`);
        this.name = "UnsupportedKoreanHolidayYearError";
        this.year = year;
    }
}
exports.UnsupportedKoreanHolidayYearError = UnsupportedKoreanHolidayYearError;
function getKoreanHolidays(year) {
    const holidays = exports.KOREAN_HOLIDAY_CALENDAR[year];
    if (!holidays)
        throw new UnsupportedKoreanHolidayYearError(year);
    return new Set(holidays);
}
function assertSupportedKoreanHolidayYear(year) {
    if (!exports.KOREAN_HOLIDAY_CALENDAR[year]) {
        throw new UnsupportedKoreanHolidayYearError(year);
    }
}
const KOREA_DATE_FORMATTER = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});
function parseIsoDate(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!match)
        return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (Number.isNaN(parsed.getTime())
        || parsed.getUTCFullYear() !== year
        || parsed.getUTCMonth() !== month - 1
        || parsed.getUTCDate() !== day) {
        return null;
    }
    return parsed;
}
function isoFromUtcDate(date) {
    return date.toISOString().slice(0, 10);
}
function isoDateInKorea(date = new Date()) {
    const parts = KOREA_DATE_FORMATTER.formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value ?? "";
    const month = parts.find((part) => part.type === "month")?.value ?? "";
    const day = parts.find((part) => part.type === "day")?.value ?? "";
    return `${year}-${month}-${day}`;
}
exports.DEFAULT_SERVICE_DAY_POLICY = Object.freeze({
    saturday: false,
    sunday: false,
    holiday: false,
});
function isDefaultServiceDayPolicy(policy) {
    return !policy.saturday && !policy.sunday && !policy.holiday;
}
function serviceDayVersionSuffix(policy) {
    return `+sd-${policy.saturday ? 1 : 0}${policy.sunday ? 1 : 0}${policy.holiday ? 1 : 0}`;
}
// Ported from mobile/src/lib/date/business-days.ts, which has these two
// helpers but frontend does not. Kept here so this module is a complete
// superset of both call sites' business-day needs.
const NEXT_BUSINESS_DAY_SEARCH_LIMIT = 30;
function createKrBusinessDayCalendar(holidayDates, opts = {}) {
    const dates = [...holidayDates];
    const supplied = opts.supportedYears ? [...opts.supportedYears] : undefined;
    const base = buildCalendar(dates, supplied, opts.version ?? "custom", exports.DEFAULT_SERVICE_DAY_POLICY, null);
    return opts.serviceDays ? base.withServiceDays(opts.serviceDays) : base;
}
/**
 * Builds one calendar over normalized factory inputs. `root` is the policy-free
 * calendar every wrapped calendar derives from; it is null only while building
 * that root itself. Keeping the inputs (not a previous calendar) is what makes
 * withServiceDays replace instead of compose.
 */
function buildCalendar(holidayDates, suppliedSupportedYears, baseVersion, policyInput, root) {
    const policy = Object.freeze({
        saturday: policyInput.saturday,
        sunday: policyInput.sunday,
        holiday: policyInput.holiday,
    });
    const version = isDefaultServiceDayPolicy(policy) ? baseVersion : `${baseVersion}${serviceDayVersionSuffix(policy)}`;
    const holidays = new Set();
    const datedYears = new Set();
    for (const date of holidayDates) {
        if (!parseIsoDate(date))
            throw new Error(`Invalid holiday date (expected YYYY-MM-DD): ${date}`);
        holidays.add(date);
        datedYears.add(Number(date.slice(0, 4)));
    }
    const supportedYears = new Set();
    for (const year of suppliedSupportedYears ?? datedYears) {
        if (!Number.isInteger(year))
            throw new Error(`Invalid supported year: ${year}`);
        supportedYears.add(year);
    }
    function assertSupportedYear(year) {
        if (!supportedYears.has(year)) {
            throw new UnsupportedKoreanHolidayYearError(year, version);
        }
    }
    function assertSupportedIsoYear(iso) {
        assertSupportedYear(Number(iso.slice(0, 4)));
    }
    function isBusinessDay(iso) {
        if (!iso)
            return false;
        const date = parseIsoDate(iso);
        if (!date)
            return false;
        // Fail closed for a valid date in an unpopulated year. This is intentionally
        // before the weekday check: an unsupported Saturday must not look safe merely
        // because it is a weekend.
        assertSupportedIsoYear(iso);
        const dayOfWeek = date.getUTCDay();
        if (dayOfWeek === 6 && !policy.saturday)
            return false;
        if (dayOfWeek === 0 && !policy.sunday)
            return false;
        // A Saturday/Sunday that is also a holiday needs BOTH flags, not either.
        if (holidays.has(iso) && !policy.holiday)
            return false;
        return true;
    }
    function diffBusinessDays(targetISO, baseISO = isoDateInKorea()) {
        const target = parseIsoDate(targetISO);
        const base = parseIsoDate(baseISO);
        if (!target || !base)
            return null;
        assertSupportedIsoYear(targetISO);
        assertSupportedIsoYear(baseISO);
        const targetTime = target.getTime();
        const baseTime = base.getTime();
        if (targetTime === baseTime)
            return 0;
        const cursor = new Date(base);
        let count = 0;
        if (targetTime > baseTime) {
            while (cursor.getTime() < targetTime) {
                cursor.setUTCDate(cursor.getUTCDate() + 1);
                if (isBusinessDay(isoFromUtcDate(cursor)))
                    count++;
            }
            return count;
        }
        while (cursor.getTime() > targetTime) {
            if (isBusinessDay(isoFromUtcDate(cursor)))
                count++;
            cursor.setUTCDate(cursor.getUTCDate() - 1);
        }
        return -count;
    }
    // Counts startISO as day 1. If startISO is not a business day, the next
    // Korean business day becomes day 1.
    function calcEndDateBusinessDays(startISO, numberOfBusinessDays) {
        if (!startISO || !Number.isFinite(numberOfBusinessDays) || numberOfBusinessDays <= 0)
            return "";
        const start = parseIsoDate(startISO);
        if (!start)
            return "";
        assertSupportedIsoYear(startISO);
        const cursor = new Date(start);
        let counted = 0;
        for (let i = 0; i < 365 && counted < numberOfBusinessDays; i += 1) {
            const iso = isoFromUtcDate(cursor);
            if (isBusinessDay(iso)) {
                counted += 1;
                if (counted === numberOfBusinessDays)
                    return iso;
            }
            cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        return "";
    }
    function nextBusinessDay(iso) {
        const start = parseIsoDate(iso);
        if (!start)
            throw new Error(`Invalid Korean calendar date: ${iso}`);
        assertSupportedIsoYear(iso);
        const cursor = new Date(start);
        for (let i = 0; i < NEXT_BUSINESS_DAY_SEARCH_LIMIT; i += 1) {
            cursor.setUTCDate(cursor.getUTCDate() + 1);
            const cursorIso = isoFromUtcDate(cursor);
            if (isBusinessDay(cursorIso))
                return cursorIso;
        }
        throw new Error(`Unable to find next Korean business day within ${NEXT_BUSINESS_DAY_SEARCH_LIMIT} days after ${iso}`);
    }
    function addBusinessDays(iso, n) {
        const parsed = parseIsoDate(iso);
        if (!parsed)
            throw new Error(`Invalid Korean calendar date: ${iso}`);
        assertSupportedIsoYear(iso);
        if (n <= 0)
            return iso;
        let cursor = iso;
        for (let i = 0; i < n; i += 1) {
            cursor = nextBusinessDay(cursor);
        }
        return cursor;
    }
    function shiftBusinessDays(iso, offset) {
        const parsed = parseIsoDate(iso);
        if (!parsed)
            throw new Error(`Invalid Korean calendar date: ${iso}`);
        assertSupportedIsoYear(iso);
        if (!Number.isInteger(offset)) {
            throw new Error(`Business-day offset must be an integer: ${offset}`);
        }
        if (offset === 0)
            return iso;
        const direction = offset > 0 ? 1 : -1;
        let remaining = Math.abs(offset);
        const cursor = new Date(parsed);
        while (remaining > 0) {
            cursor.setUTCDate(cursor.getUTCDate() + direction);
            const cursorIso = isoFromUtcDate(cursor);
            if (isBusinessDay(cursorIso))
                remaining -= 1;
        }
        return isoFromUtcDate(cursor);
    }
    function countBusinessDays(startISO, endISO) {
        const start = parseIsoDate(startISO);
        const end = parseIsoDate(endISO);
        if (!start || !end || start.getTime() > end.getTime())
            return null;
        assertSupportedIsoYear(startISO);
        assertSupportedIsoYear(endISO);
        const cursor = new Date(start);
        let count = 0;
        while (cursor.getTime() <= end.getTime()) {
            if (isBusinessDay(isoFromUtcDate(cursor)))
                count += 1;
            cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        return count;
    }
    function withServiceDays(next) {
        if (isDefaultServiceDayPolicy(next))
            return root ?? calendar;
        return buildCalendar(holidayDates, [...supportedYears], baseVersion, next, root ?? calendar);
    }
    const calendar = {
        version,
        assertSupportedYear,
        isBusinessDay,
        calcEndDateBusinessDays,
        addBusinessDays,
        shiftBusinessDays,
        countBusinessDays,
        diffBusinessDays,
        nextBusinessDay,
        withServiceDays,
    };
    return calendar;
}
exports.KR_BUILTIN_CALENDAR = createKrBusinessDayCalendar(exports.KR_BUILTIN_HOLIDAYS, {
    version: exports.KOREAN_HOLIDAY_CALENDAR_VERSION,
    supportedYears: Object.keys(exports.KOREAN_HOLIDAY_CALENDAR).map(Number),
});
function isBusinessDayKr(iso) {
    return exports.KR_BUILTIN_CALENDAR.isBusinessDay(iso);
}
function diffBusinessDaysKr(targetISO, baseISO = isoDateInKorea()) {
    return exports.KR_BUILTIN_CALENDAR.diffBusinessDays(targetISO, baseISO);
}
// Counts startISO as day 1. If startISO is not a business day, the next
// Korean business day becomes day 1.
function calcEndDateBusinessDays(startISO, numberOfBusinessDays) {
    return exports.KR_BUILTIN_CALENDAR.calcEndDateBusinessDays(startISO, numberOfBusinessDays);
}
/** The start date such that `numberOfBusinessDays` service days of `calendar` end exactly on `endISO`. */
function calcStartDateBusinessDays(calendar, endISO, numberOfBusinessDays) {
    if (typeof endISO !== "string" || !parseIsoDate(endISO))
        return "";
    if (!Number.isInteger(numberOfBusinessDays) || numberOfBusinessDays < 1)
        return "";
    if (!calendar.isBusinessDay(endISO))
        return "";
    const startISO = calendar.shiftBusinessDays(endISO, -(numberOfBusinessDays - 1));
    return calendar.calcEndDateBusinessDays(startISO, numberOfBusinessDays) === endISO ? startISO : "";
}
function nextBusinessDayKr(iso) {
    return exports.KR_BUILTIN_CALENDAR.nextBusinessDay(iso);
}
function addBusinessDaysKr(iso, n) {
    return exports.KR_BUILTIN_CALENDAR.addBusinessDays(iso, n);
}
/**
 * Applies a signed business-day offset using the authoritative Korean
 * calendar. Unlike addBusinessDaysKr this helper is intended for editor
 * suffix moves, where a reverse move must restore the original vector.
 */
function shiftBusinessDaysKr(iso, offset) {
    return exports.KR_BUILTIN_CALENDAR.shiftBusinessDays(iso, offset);
}
function countBusinessDaysKr(startISO, endISO) {
    return exports.KR_BUILTIN_CALENDAR.countBusinessDays(startISO, endISO);
}
