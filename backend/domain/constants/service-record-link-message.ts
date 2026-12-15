export const SERVICE_RECORD_LINK_RULE_ID = "system:service_record_link";
export const SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY = "service_record_link_sms";
export const SERVICE_RECORD_LINK_SMS_AUTOMATION_KEY = "SERVICE_RECORD_LINK_SMS";
export const SERVICE_RECORD_LINK_SMS_TITLE = "제공기록지 작성 링크";
// Historical message-log label; scheduling is defined by getServiceRecordLinkScheduledFor.
export const SERVICE_RECORD_LINK_SMS_TRIGGER_TYPE = "service_start_at_15";
export const SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON =
    "제공기록지 링크 발송 작업 생성 재시도 대기";
export const SERVICE_RECORD_LINK_RESCHEDULED_REASON = "Service record link rescheduled";
export const SERVICE_RECORD_LINK_ENDED_REASON = "Service record link schedule ended";
export const SERVICE_RECORD_LINK_PRE_BOOKING_REASON = "예약 전 고객이라 제공기록지 링크를 발송하지 않았습니다";
export const SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON = "Service record link branch disabled";

/** Exact key shape emitted by ServiceRecordLinkService.sendNow manual jobs. */
export const SERVICE_RECORD_LINK_MANUAL_DEDUPE_PATTERN =
    "^system:service_record_link:(schedule:[0-9]+:primary|group:[0-9]+:employee:[0-9]+):manual:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

export function serviceRecordAutomaticJobKey(scheduleId: number, employeeId?: number): string {
    const key = `${SERVICE_RECORD_LINK_RULE_ID}:schedule:${scheduleId}:primary`;
    return employeeId === undefined ? key : `${key}:employee:${employeeId}`;
}

export function isServiceRecordLinkManualDedupeKey(value: string): boolean {
    return new RegExp(SERVICE_RECORD_LINK_MANUAL_DEDUPE_PATTERN).test(value);
}

// The caregiver date window and link validity share this allowance.
export const CAREGIVER_DATE_WINDOW_DAYS = 7;

const KST_OFFSET = "+09:00";
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function atKstHour(date: Date, hour: number): Date {
    const ymd = date.toISOString().slice(0, 10);
    const hh = String(hour).padStart(2, "0");
    return new Date(`${ymd}T${hh}:00:00${KST_OFFSET}`);
}

/** KST's calendar date for @db.Date columns, and midnight for instant columns. */
export function getServiceRecordKstDay(now: Date): { kstDate: Date; kstDayStart: Date } {
    const kstDate = new Date(now.getTime() + KST_OFFSET_MS);
    kstDate.setUTCHours(0, 0, 0, 0);
    return { kstDate, kstDayStart: atKstHour(kstDate, 0) };
}

export function getServiceRecordLinkScheduledFor(startDate: Date): Date {
    const previousDate = new Date(startDate.getTime() - 86_400_000);
    return atKstHour(previousDate, 12);
}

/**
 * When the case transitions to AWAITING_COMPLETION / becomes due for finalization.
 * This is the end date itself at 20:00 KST — unaffected by the link's expiry.
 */
export function getServiceRecordFinalizationDueAt(endDate: Date): Date {
    return atKstHour(endDate, 20);
}

/**
 * When the caregiver's 제공기록지 link expires: 00:00 KST on end + CAREGIVER_DATE_WINDOW_DAYS + 1 (end + 8).
 * `endDate` values are UTC-midnight `@db.Date` values and `atKstHour` reads the date
 * portion via `toISOString().slice(0, 10)`, so plain UTC day arithmetic is correct here.
 */
export function getServiceRecordTokenExpiresAt(endDate: Date): Date {
    const nextDate = new Date(endDate.getTime() + (CAREGIVER_DATE_WINDOW_DAYS + 1) * 86_400_000);
    return atKstHour(nextDate, 0);
}

/** When service has ended: 00:00 KST on the day after the end date. */
export function getServiceRecordServiceEndedAt(endDate: Date): Date {
    const nextDate = new Date(endDate.getTime() + 86_400_000);
    return atKstHour(nextDate, 0);
}

/** Link expiry and finalization eligibility share the next midnight after client completion. */
export function getCompletedClientServiceRecordDueAt(completedAt: Date): Date {
    const kstDate = new Date(completedAt.getTime() + 9 * 3_600_000);
    return getServiceRecordServiceEndedAt(kstDate);
}
