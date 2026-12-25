// Caregiver reminders for service-record days that were never submitted.
// This file only names the two system rules, their SMS delivery identity and
// their dedupe keys. The job that creates the jobs lives in a later unit.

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
