// Caregiver reminders for service-record days that were never submitted.
// This file names the two system rules, their SMS delivery identity, their dedupe
// keys, the payload keys a reminder job carries and the texts the send-time recheck
// shows in the message history. The job creation lives in ServiceRecordReminderService.

export const SERVICE_RECORD_REMINDER_RULE_ID = "system:service_record_reminder";
export const SERVICE_RECORD_MISSED_DATES_RULE_ID = "system:service_record_missed_dates";

export const SERVICE_RECORD_REMINDER_SMS_LOG_TEMPLATE_KEY = "service_record_reminder_sms";
export const SERVICE_RECORD_REMINDER_SMS_AUTOMATION_KEY = "SERVICE_RECORD_REMINDER_SMS";
export const SERVICE_RECORD_REMINDER_SMS_TRIGGER_TYPE = "service_record_missed_day";
export const SERVICE_RECORD_REMINDER_SMS_TITLE = "제공기록지 미작성 알림";

export const SERVICE_RECORD_MISSED_DATES_SMS_LOG_TEMPLATE_KEY = "service_record_missed_dates_sms";
export const SERVICE_RECORD_MISSED_DATES_SMS_AUTOMATION_KEY = "SERVICE_RECORD_MISSED_DATES_SMS";
export const SERVICE_RECORD_MISSED_DATES_SMS_TRIGGER_TYPE = "service_record_missed_dates_at_end";
export const SERVICE_RECORD_MISSED_DATES_SMS_TITLE = "제공기록지 미제출 날짜 안내";

export interface ServiceRecordReminderDedupeInput {
    clientId: number;
    scheduleId: number;
    employeeId: number;
}

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function requireYmd(value: string): string {
    if (!YMD_PATTERN.test(value)) throw new Error(`Expected a YYYY-MM-DD date, received "${value}"`);
    return value;
}

function reminderKeyBase(ruleId: string, input: ServiceRecordReminderDedupeInput): string {
    return `${ruleId}:client:${input.clientId}:schedule:${input.scheduleId}:employee:${input.employeeId}`;
}

/** One job per missed service day D, for the caregiver on the client's current schedule. */
export function serviceRecordReminderDedupeKey(input: ServiceRecordReminderDedupeInput & { date: string }): string {
    return `${reminderKeyBase(SERVICE_RECORD_REMINDER_RULE_ID, input)}:date:${requireYmd(input.date)}`;
}

/** One job per end date, listing every missed day before it. */
export function serviceRecordMissedDatesDedupeKey(input: ServiceRecordReminderDedupeInput & { endDate: string }): string {
    return `${reminderKeyBase(SERVICE_RECORD_MISSED_DATES_RULE_ID, input)}:end:${requireYmd(input.endDate)}`;
}

/** Which reminder a job is: A (one missed day) or B (the list at the end date). */
export const SERVICE_RECORD_REMINDER_KIND = {
    MISSED_DAY: "missed_day",
    MISSED_DATES: "missed_dates",
} as const;
export type ServiceRecordReminderKind = (typeof SERVICE_RECORD_REMINDER_KIND)[keyof typeof SERVICE_RECORD_REMINDER_KIND];

/** `templateVariables` keys that only the reminder code reads (the text never shows them). */
export const SERVICE_RECORD_REMINDER_KIND_VARIABLE = "reminderKind";
/** A: the missed day. B: the end date. Both `YYYY-MM-DD`; the dedupe key must agree with it. */
export const SERVICE_RECORD_REMINDER_DATE_VARIABLE = "reminderDate";
/** JSON `{ householdBabyCount, members: [{ activeRank, url }] }`, written at send time when a caregiver has several links. */
export const SERVICE_RECORD_REMINDER_LINKS_VARIABLE = "serviceRecordReminderLinks";

/** Shown in the message history after the delivery's "메시지 발송 건너뜀: " prefix. */
export const SERVICE_RECORD_REMINDER_SKIP_REASONS = {
    NO_LINK: "제공기록지 링크가 없어 알림을 보내지 않았습니다",
    NOT_TODAY: "알림 예정일이 지나 발송하지 않았습니다",
    CLIENT_UNAVAILABLE: "고객이 중단되었거나 삭제되어 알림을 보내지 않았습니다",
    ASSIGNMENT_CHANGED: "제공인력 배정이 바뀌어 알림을 보내지 않았습니다",
    DAY_SUBMITTED: "해당 날짜는 더 이상 미제출 상태가 아니어서 알림을 보내지 않았습니다",
    RECORD_COMPLETE: "제공기록지가 모두 작성되어 알림을 보내지 않았습니다",
    NO_MISSED_DATES: "제출되지 않은 날짜가 없어 알림을 보내지 않았습니다",
    END_DATE_CHANGED: "서비스 종료일이 바뀌어 알림을 보내지 않았습니다",
    TEMPLATE_BLANK: "알림 문구가 비어 있어 알림을 보내지 않았습니다",
    INVALID_JOB: "알림 정보를 확인할 수 없어 알림을 보내지 않았습니다",
} as const;

const WEEKDAY_TEXT = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** `2026-12-10` -> `12월 10일(목)`. The text the two reminder templates use for a date. */
export function serviceRecordReminderDateText(date: string): string {
    const ymd = requireYmd(date);
    const parsed = new Date(`${ymd}T00:00:00Z`);
    if (parsed.toISOString().slice(0, 10) !== ymd) throw new Error(`Not a calendar date: "${date}"`);
    return `${parsed.getUTCMonth() + 1}월 ${parsed.getUTCDate()}일(${WEEKDAY_TEXT[parsed.getUTCDay()]})`;
}

/** Reminder B lists its dates in date order, joined with a comma and a space. */
export function serviceRecordReminderDatesText(dates: readonly string[]): string {
    return [...dates].sort().map(serviceRecordReminderDateText).join(", ");
}

export function isServiceRecordReminderRuleId(ruleId: string): boolean {
    return ruleId === SERVICE_RECORD_REMINDER_RULE_ID || ruleId === SERVICE_RECORD_MISSED_DATES_RULE_ID;
}

/** True for a message log written by one of the two reminders (its log template key, not the job's template key). */
export function isServiceRecordReminderLogTemplateKey(templateKey: string): boolean {
    return templateKey === SERVICE_RECORD_REMINDER_SMS_LOG_TEMPLATE_KEY
        || templateKey === SERVICE_RECORD_MISSED_DATES_SMS_LOG_TEMPLATE_KEY;
}

/** Shown in the message history when a failed reminder SMS is not sent again because it is no longer right to send. */
export const SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON = "제공기록지 알림의 발송 조건이 바뀌어 다시 보내지 않았습니다";

/**
 * The date a reminder job was created for, read from its payload: the missed day for reminder A, the end
 * date for reminder B. The send-time recheck and the SMS occurrence ledger both use this one reader, so the
 * date that decides "is this still today's reminder" and the date that makes one reminder a different
 * occurrence from the next cannot drift. Null when absent or not a real `YYYY-MM-DD` calendar date.
 */
export function readServiceRecordReminderDate(payload: unknown): string | null {
    if (!payload || typeof payload !== "object") return null;
    const variables = (payload as { templateVariables?: unknown }).templateVariables;
    if (!variables || typeof variables !== "object") return null;
    const value = (variables as Record<string, unknown>)[SERVICE_RECORD_REMINDER_DATE_VARIABLE];
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}
