import {
  CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS,
  DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE,
  DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS,
  MESSAGE_TRIGGER_EVENT_TYPES,
  MESSAGE_TRIGGER_OFFSET_TYPES,
  MESSAGE_TRIGGER_RECIPIENT_TYPES,
  MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES,
  MESSAGE_TRIGGER_TARGET_CLIENT_STATUS_LABELS,
  MESSAGE_TRIGGER_TEMPLATE_KEYS,
  SERVICE_RECORD_REMINDER_TRIGGER_TEMPLATE_KEYS,
  SMS_TRIGGER_TEMPLATE_KEYS,
  createMessageTriggerRuleSchema,
  updateMessageTriggerRuleSchema,
} from "./message";

const validRule = {
  name: "서비스 종료 안내",
  isActive: true,
  eventType: "SERVICE_END",
  offsetType: "SAME_DAY",
  offsetDays: 0,
  recipientType: "CLIENT",
  templateKey: "SERVICE_END_NOTICE",
} as const;

describe("message trigger shared contract", () => {
  it("derives the public option unions from canonical tuples", () => {
    expect(MESSAGE_TRIGGER_EVENT_TYPES).toEqual([
      "CLIENT_CREATED", "SERVICE_START", "SERVICE_END", "EMPLOYEE_ASSIGNED",
    ]);
    expect(MESSAGE_TRIGGER_OFFSET_TYPES).toEqual([
      "IMMEDIATE", "SAME_DAY", "BEFORE_DAYS", "AFTER_DAYS",
    ]);
    expect(MESSAGE_TRIGGER_RECIPIENT_TYPES).toEqual([
      "CLIENT", "PRIMARY_EMPLOYEE", "SECONDARY_EMPLOYEE",
    ]);
    expect(MESSAGE_TRIGGER_TEMPLATE_KEYS).toContain("SERVICE_END_NOTICE");
    expect(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS).toContain("SERVICE_END_NOTICE");
  });

  it("lists exactly the two caregiver missed-record reminders and keeps them out of the configurable list", () => {
    expect(SERVICE_RECORD_REMINDER_TRIGGER_TEMPLATE_KEYS).toEqual([
      "SERVICE_RECORD_REMINDER",
      "SERVICE_RECORD_MISSED_DATES",
    ]);
    for (const key of SERVICE_RECORD_REMINDER_TRIGGER_TEMPLATE_KEYS) {
      expect(MESSAGE_TRIGGER_TEMPLATE_KEYS).toContain(key);
      expect(SMS_TRIGGER_TEMPLATE_KEYS).toContain(key);
      expect(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS).not.toContain(key);
    }
    expect(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS).not.toContain("SERVICE_RECORD_LINK");
  });

  it("accepts SERVICE_END_NOTICE and preserves backend-owned fields", () => {
    expect(createMessageTriggerRuleSchema.parse({ ...validRule, backendOnly: "kept" })).toEqual({
      ...validRule,
      backendOnly: "kept",
    });
  });

  it.each([
    ["invalid template key", { templateKey: "NOT_A_TEMPLATE" }],
    ["negative offset", { offsetDays: -1 }],
    ["fractional offset", { offsetDays: 1.5 }],
    ["empty name", { name: "" }],
  ])("rejects %s", (_label, override) => {
    expect(createMessageTriggerRuleSchema.safeParse({ ...validRule, ...override }).success).toBe(false);
  });

  it("keeps update fields optional while applying the same enum constraints", () => {
    expect(updateMessageTriggerRuleSchema.parse({ templateKey: "SERVICE_END_NOTICE" })).toEqual({
      templateKey: "SERVICE_END_NOTICE",
    });
    expect(updateMessageTriggerRuleSchema.safeParse({ offsetDays: 2.25 }).success).toBe(false);
    expect(updateMessageTriggerRuleSchema.safeParse({ templateKey: "NOPE" }).success).toBe(false);
  });
});

describe("rule send time", () => {
  it.each(["00:00", "09:00", "10:37", "23:59"])("accepts KST time %s", (sendTime) => {
    expect(createMessageTriggerRuleSchema.parse({ ...validRule, sendTime }).sendTime).toBe(sendTime);
  });
  it.each(["24:00", "12:60", "9:00", "09:00:00", "", null, 930])("rejects invalid time %s", (sendTime) => {
    expect(createMessageTriggerRuleSchema.safeParse({ ...validRule, sendTime }).success).toBe(false);
    expect(updateMessageTriggerRuleSchema.safeParse({ sendTime }).success).toBe(false);
  });
  it("does not invent a time for legacy partial updates", () => {
    expect(updateMessageTriggerRuleSchema.parse({ name: "renamed" })).not.toHaveProperty("sendTime");
  });

  it("exposes the rule target statuses, labels and defaults", () => {
    expect(MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES).toEqual([
      "all", "pre_booking", "waiting", "active",
    ]);
    expect(MESSAGE_TRIGGER_TARGET_CLIENT_STATUS_LABELS).toEqual({
      all: "전체",
      pre_booking: "예약 전",
      waiting: "대기",
      active: "진행",
    });
    expect(DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS).toBe("all");
    expect(DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE).toBe(true);
  });

  it.each(MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES)(
    "accepts targetClientStatus %s and a boolean retryOnFailure",
    targetClientStatus => {
      expect(
        createMessageTriggerRuleSchema.parse({ ...validRule, targetClientStatus, retryOnFailure: false }),
      ).toEqual({ ...validRule, targetClientStatus, retryOnFailure: false });
      expect(updateMessageTriggerRuleSchema.parse({ targetClientStatus, retryOnFailure: true })).toEqual({
        targetClientStatus,
        retryOnFailure: true,
      });
    },
  );

  it("still accepts payloads without the two rule fields", () => {
    expect(createMessageTriggerRuleSchema.parse(validRule)).toEqual(validRule);
    expect(updateMessageTriggerRuleSchema.parse({})).toEqual({});
  });

  it.each([
    ["unknown targetClientStatus", { targetClientStatus: "ended" }],
    ["non-boolean retryOnFailure", { retryOnFailure: "true" }],
    ["numeric retryOnFailure", { retryOnFailure: 1 }],
  ])("rejects %s", (_label, override) => {
    expect(createMessageTriggerRuleSchema.safeParse({ ...validRule, ...override }).success).toBe(false);
    expect(updateMessageTriggerRuleSchema.safeParse(override).success).toBe(false);
  });
});
