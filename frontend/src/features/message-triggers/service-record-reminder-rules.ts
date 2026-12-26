import type { TriggerTemplateKey } from "./types";

/**
 * The two caregiver reminders for missed service records are global system rules. Their stored
 * event and offset are nominal (the reminder service creates the jobs itself), so every screen
 * that names them shows these fixed words instead of the stored event, offset or time.
 * The rules are identified by template key, never by id.
 */
export const SERVICE_RECORD_REMINDER_RULE_TEMPLATE_KEYS = [
  "SERVICE_RECORD_REMINDER",
  "SERVICE_RECORD_MISSED_DATES",
] as const satisfies readonly TriggerTemplateKey[];

export type ServiceRecordReminderRuleTemplateKey =
  (typeof SERVICE_RECORD_REMINDER_RULE_TEMPLATE_KEYS)[number];

export interface ServiceRecordReminderRulePresentation {
  /** When the reminder goes out, in words. */
  timing: string;
  /** Who receives it, in words. */
  recipient: string;
}

const SERVICE_RECORD_REMINDER_RULE_PRESENTATION: Readonly<
  Record<ServiceRecordReminderRuleTemplateKey, ServiceRecordReminderRulePresentation>
> = {
  SERVICE_RECORD_REMINDER: {
    timing: "기록이 없는 날의 다음 날 오전 9시",
    recipient: "담당 제공인력",
  },
  SERVICE_RECORD_MISSED_DATES: {
    timing: "서비스 종료일 오전 9시",
    recipient: "담당 제공인력",
  },
};

export function isServiceRecordReminderRuleTemplateKey(
  templateKey: string | null | undefined,
): templateKey is ServiceRecordReminderRuleTemplateKey {
  return (SERVICE_RECORD_REMINDER_RULE_TEMPLATE_KEYS as readonly string[]).includes(templateKey ?? "");
}

export function getServiceRecordReminderRulePresentation(
  rule: { templateKey: string },
): ServiceRecordReminderRulePresentation | null {
  return isServiceRecordReminderRuleTemplateKey(rule.templateKey)
    ? SERVICE_RECORD_REMINDER_RULE_PRESENTATION[rule.templateKey]
    : null;
}

/** One line for a rule list: "기록이 없는 날의 다음 날 오전 9시 · 담당 제공인력". */
export function getServiceRecordReminderRuleSummary(
  rule: { templateKey: string },
): string | null {
  const presentation = getServiceRecordReminderRulePresentation(rule);
  return presentation ? `${presentation.timing} · ${presentation.recipient}` : null;
}
