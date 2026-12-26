import { z } from "zod";
import type { SystemTemplateKey } from "./system-template";
/** Canonical values shared by the trigger API, forms, and scheduler. */
export declare const MESSAGE_TRIGGER_EVENT_TYPES: readonly ["CLIENT_CREATED", "SERVICE_START", "SERVICE_END", "EMPLOYEE_ASSIGNED"];
export type MessageTriggerEventType = (typeof MESSAGE_TRIGGER_EVENT_TYPES)[number];
export declare const MESSAGE_TRIGGER_OFFSET_TYPES: readonly ["IMMEDIATE", "SAME_DAY", "BEFORE_DAYS", "AFTER_DAYS"];
export type MessageTriggerOffsetType = (typeof MESSAGE_TRIGGER_OFFSET_TYPES)[number];
export declare const MESSAGE_TRIGGER_RECIPIENT_TYPES: readonly ["CLIENT", "PRIMARY_EMPLOYEE", "SECONDARY_EMPLOYEE"];
export type MessageTriggerRecipientType = (typeof MESSAGE_TRIGGER_RECIPIENT_TYPES)[number];
/** UI group mode; each projected child/job still has a single recipient type. */
export declare const MESSAGE_TRIGGER_RECIPIENT_MODES: readonly ["CLIENT", "PRIMARY_EMPLOYEE", "SECONDARY_EMPLOYEE", "BOTH_EMPLOYEES"];
export type MessageTriggerRecipientMode = (typeof MESSAGE_TRIGGER_RECIPIENT_MODES)[number];
export interface MessageTriggerRuleGroup {
    id: string;
    branchId: string;
    name: string;
    recipientMode: MessageTriggerRecipientMode;
    version: number;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
}
export declare const MESSAGE_TRIGGER_TEMPLATE_KEYS: readonly ["CAREGIVER_SERVICE_START_NOTICE", "CAREGIVER_SERVICE_END_NOTICE", "CLIENT_WELCOME", "SERVICE_START_REMINDER", "SERVICE_INFO", "SERVICE_END_REMINDER", "EMPLOYEE_ASSIGNED", "SERVICE_RECORD_LINK", "SERVICE_RECORD_REMINDER", "SERVICE_RECORD_MISSED_DATES", "CLIENT_GREETING", "PRICE_INFO", "REMINDER", "THANKS", "SURVEY", "INFO", "SERVICE_END_NOTICE"];
export type MessageTriggerTemplateKey = (typeof MESSAGE_TRIGGER_TEMPLATE_KEYS)[number];
/**
 * Which clients a trigger rule applies to, by their service stage at send time.
 * Backend parity: backend/domain/constants/message-trigger-catalog.ts.
 */
export declare const MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES: readonly ["all", "pre_booking", "waiting", "active"];
export type MessageTriggerTargetClientStatus = (typeof MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES)[number];
export declare const DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS: MessageTriggerTargetClientStatus;
export declare const DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE = true;
export declare const MESSAGE_TRIGGER_TARGET_CLIENT_STATUS_LABELS: Readonly<Record<MessageTriggerTargetClientStatus, string>>;
export declare const messageTriggerEventTypeSchema: z.ZodEnum<{
    EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
    CLIENT_CREATED: "CLIENT_CREATED";
    SERVICE_START: "SERVICE_START";
    SERVICE_END: "SERVICE_END";
}>;
export declare const messageTriggerOffsetTypeSchema: z.ZodEnum<{
    IMMEDIATE: "IMMEDIATE";
    SAME_DAY: "SAME_DAY";
    BEFORE_DAYS: "BEFORE_DAYS";
    AFTER_DAYS: "AFTER_DAYS";
}>;
export declare const messageTriggerRecipientTypeSchema: z.ZodEnum<{
    CLIENT: "CLIENT";
    PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
    SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
}>;
export declare const messageTriggerRecipientModeSchema: z.ZodEnum<{
    CLIENT: "CLIENT";
    PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
    SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    BOTH_EMPLOYEES: "BOTH_EMPLOYEES";
}>;
export declare const messageTriggerTemplateKeySchema: z.ZodEnum<{
    SERVICE_INFO: "SERVICE_INFO";
    CLIENT_GREETING: "CLIENT_GREETING";
    PRICE_INFO: "PRICE_INFO";
    REMINDER: "REMINDER";
    THANKS: "THANKS";
    SURVEY: "SURVEY";
    INFO: "INFO";
    SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
    EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
    SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
    CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
    CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
    SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
    SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
    CLIENT_WELCOME: "CLIENT_WELCOME";
    SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
    SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
}>;
export declare const messageTriggerTargetClientStatusSchema: z.ZodEnum<{
    pre_booking: "pre_booking";
    waiting: "waiting";
    active: "active";
    all: "all";
}>;
/**
 * Variables each scheduler can derive without operator input.
 * Backend parity is enforced by message-trigger-template-consistency.spec.ts.
 */
export declare const MESSAGE_TRIGGER_AUTOMATIC_VARIABLE_KEYS: Readonly<Record<MessageTriggerTemplateKey, readonly string[]>>;
export declare const SMS_TRIGGER_TO_SYSTEM_TEMPLATE: Partial<Record<MessageTriggerTemplateKey, SystemTemplateKey>>;
export declare const SMS_TRIGGER_TEMPLATE_KEYS: MessageTriggerTemplateKey[];
export declare const SERVICE_RECORD_REMINDER_TRIGGER_TEMPLATE_KEYS: readonly ["SERVICE_RECORD_REMINDER", "SERVICE_RECORD_MISSED_DATES"];
export type ServiceRecordReminderTriggerTemplateKey = (typeof SERVICE_RECORD_REMINDER_TRIGGER_TEMPLATE_KEYS)[number];
export declare const CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS: MessageTriggerTemplateKey[];
export declare function getTriggerTemplateChannel(key: MessageTriggerTemplateKey): "sms" | "unsupported";
export type SupportedTriggerProvider = "sms";
export interface MessageTriggerTemplateVariable {
    key: string;
    label: string;
}
export interface MessageTriggerTemplateProviderConfig {
    templateKey: string;
}
export interface MessageTriggerTemplateCatalogItem {
    key: MessageTriggerTemplateKey;
    name: string;
    description: string;
    allowedEventTypes: MessageTriggerEventType[];
    allowedRecipientTypes: MessageTriggerRecipientType[];
    requiredVariables: MessageTriggerTemplateVariable[];
    providers: Partial<Record<SupportedTriggerProvider, MessageTriggerTemplateProviderConfig>>;
}
export interface MessageTriggerRule {
    id: string;
    /** Nullable for system/default rules; absent on older servers. */
    groupId?: string | null;
    branchId: string | null;
    name: string;
    /**
     * Effective activation for the requesting branch.
     *
     * For a branch-owned rule this is the rule's own flag. For a global rule
     * (`branchId === null`) it is `rule.isActive && (override?.isActive ?? true)` —
     * a branch may only opt OUT of a global rule, never opt in.
     */
    isActive: boolean;
    /** Server-owned default marker; absent on older API responses. Defaults cannot be deleted. */
    isDefault?: boolean;
    /**
     * True when a global rule is switched off globally, so no branch can turn it
     * back on. Absent/false for branch-owned rules. Drives the disabled state of
     * the activation toggle.
     */
    isLockedByGlobal?: boolean;
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
    offsetDays: number;
    /** HH:mm in Asia/Seoul; absent on older servers means 09:00. */
    sendTime?: string;
    recipientType: MessageTriggerRecipientType;
    templateKey: MessageTriggerTemplateKey;
    /** Which clients the rule applies to; the server always returns it (default `all`). */
    targetClientStatus: MessageTriggerTargetClientStatus;
    /** Whether a failed send is retried automatically; the server always returns it (default `true`). */
    retryOnFailure: boolean;
    createdAt: string;
    updatedAt: string;
}
/** A group projects one execution rule per recipient; children never repeat in standaloneRules. */
export interface MessageTriggerRuleGroupView extends MessageTriggerRuleGroup {
    rules: MessageTriggerRule[];
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
    offsetDays: number;
    sendTime: string;
    targetClientStatus: MessageTriggerTargetClientStatus;
    retryOnFailure: boolean;
    isActive: boolean;
    recipientTemplates: Partial<Record<MessageTriggerRecipientType, MessageTriggerTemplateKey>>;
}
export interface MessageTriggerRuleGroupList {
    groups: MessageTriggerRuleGroupView[];
    standaloneRules: MessageTriggerRule[];
}
export interface CreateMessageTriggerRuleGroupDto {
    name: string;
    recipientMode: MessageTriggerRecipientMode;
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
    offsetDays?: number;
    sendTime?: string;
    targetClientStatus?: MessageTriggerTargetClientStatus;
    retryOnFailure?: boolean;
    isActive?: boolean;
    recipientTemplates: Partial<Record<MessageTriggerRecipientType, MessageTriggerTemplateKey>>;
}
export interface UpdateMessageTriggerRuleGroupDto extends CreateMessageTriggerRuleGroupDto {
    expectedVersion: number;
}
export interface PreviewMessageTriggerRuleGroupDto {
    draft: CreateMessageTriggerRuleGroupDto;
    clientId?: number;
    employeeScheduleId?: number;
}
export interface MessageTriggerRuleGroupPreviewRecipient {
    ruleId: string;
    recipientType: MessageTriggerRecipientType;
    employeeId: number | null;
    employeeScheduleId: number | null;
    recipientName: string | null;
    recipientPhone: string | null;
    templateKey: MessageTriggerTemplateKey;
    body: string | null;
    count: number;
    scheduledFor: string | null;
    anchorSource: "client.createdAt" | "client.startDate" | "client.endDate" | "employee_schedule.startDate" | "employee_schedule.endDate";
    anchorDate: string | null;
    outcome: "ready" | "skip" | "needs_setup" | "unavailable";
    reason: string | null;
}
export interface MessageTriggerRuleGroupPreviewResponse {
    complete: boolean;
    recipients: MessageTriggerRuleGroupPreviewRecipient[];
    count: number;
}
/**
 * Runtime validation for `POST /message-trigger-rules`.
 *
 * Backend-owned fields are intentionally preserved instead of stripped. This
 * lets a client validate the shared fields while forwarding fields added by a
 * newer backend without silently losing them.
 */
export declare const createMessageTriggerRuleSchema: z.ZodObject<{
    name: z.ZodString;
    isActive: z.ZodOptional<z.ZodBoolean>;
    eventType: z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>;
    offsetType: z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>;
    offsetDays: z.ZodOptional<z.ZodNumber>;
    sendTime: z.ZodOptional<z.ZodString>;
    recipientType: z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>;
    templateKey: z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>;
    targetClientStatus: z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>;
    retryOnFailure: z.ZodOptional<z.ZodBoolean>;
}, z.core.$loose>;
/** Runtime validation for `PATCH/PUT /message-trigger-rules/:id`. */
export declare const updateMessageTriggerRuleSchema: z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    isActive: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
    eventType: z.ZodOptional<z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>>;
    offsetType: z.ZodOptional<z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>>;
    offsetDays: z.ZodOptional<z.ZodOptional<z.ZodNumber>>;
    sendTime: z.ZodOptional<z.ZodOptional<z.ZodString>>;
    recipientType: z.ZodOptional<z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>>;
    templateKey: z.ZodOptional<z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>>;
    targetClientStatus: z.ZodOptional<z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>>;
    retryOnFailure: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
}, z.core.$loose>;
export declare const CreateMessageTriggerRuleSchema: z.ZodObject<{
    name: z.ZodString;
    isActive: z.ZodOptional<z.ZodBoolean>;
    eventType: z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>;
    offsetType: z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>;
    offsetDays: z.ZodOptional<z.ZodNumber>;
    sendTime: z.ZodOptional<z.ZodString>;
    recipientType: z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>;
    templateKey: z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>;
    targetClientStatus: z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>;
    retryOnFailure: z.ZodOptional<z.ZodBoolean>;
}, z.core.$loose>;
export declare const UpdateMessageTriggerRuleSchema: z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    isActive: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
    eventType: z.ZodOptional<z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>>;
    offsetType: z.ZodOptional<z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>>;
    offsetDays: z.ZodOptional<z.ZodOptional<z.ZodNumber>>;
    sendTime: z.ZodOptional<z.ZodOptional<z.ZodString>>;
    recipientType: z.ZodOptional<z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>>;
    templateKey: z.ZodOptional<z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>>;
    targetClientStatus: z.ZodOptional<z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>>;
    retryOnFailure: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
}, z.core.$loose>;
export declare const createMessageTriggerRuleDtoSchema: z.ZodObject<{
    name: z.ZodString;
    isActive: z.ZodOptional<z.ZodBoolean>;
    eventType: z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>;
    offsetType: z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>;
    offsetDays: z.ZodOptional<z.ZodNumber>;
    sendTime: z.ZodOptional<z.ZodString>;
    recipientType: z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>;
    templateKey: z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>;
    targetClientStatus: z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>;
    retryOnFailure: z.ZodOptional<z.ZodBoolean>;
}, z.core.$loose>;
export declare const updateMessageTriggerRuleDtoSchema: z.ZodObject<{
    name: z.ZodOptional<z.ZodString>;
    isActive: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
    eventType: z.ZodOptional<z.ZodEnum<{
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        CLIENT_CREATED: "CLIENT_CREATED";
        SERVICE_START: "SERVICE_START";
        SERVICE_END: "SERVICE_END";
    }>>;
    offsetType: z.ZodOptional<z.ZodEnum<{
        IMMEDIATE: "IMMEDIATE";
        SAME_DAY: "SAME_DAY";
        BEFORE_DAYS: "BEFORE_DAYS";
        AFTER_DAYS: "AFTER_DAYS";
    }>>;
    offsetDays: z.ZodOptional<z.ZodOptional<z.ZodNumber>>;
    sendTime: z.ZodOptional<z.ZodOptional<z.ZodString>>;
    recipientType: z.ZodOptional<z.ZodEnum<{
        CLIENT: "CLIENT";
        PRIMARY_EMPLOYEE: "PRIMARY_EMPLOYEE";
        SECONDARY_EMPLOYEE: "SECONDARY_EMPLOYEE";
    }>>;
    templateKey: z.ZodOptional<z.ZodEnum<{
        SERVICE_INFO: "SERVICE_INFO";
        CLIENT_GREETING: "CLIENT_GREETING";
        PRICE_INFO: "PRICE_INFO";
        REMINDER: "REMINDER";
        THANKS: "THANKS";
        SURVEY: "SURVEY";
        INFO: "INFO";
        SERVICE_END_NOTICE: "SERVICE_END_NOTICE";
        EMPLOYEE_ASSIGNED: "EMPLOYEE_ASSIGNED";
        SERVICE_RECORD_LINK: "SERVICE_RECORD_LINK";
        CAREGIVER_SERVICE_START_NOTICE: "CAREGIVER_SERVICE_START_NOTICE";
        CAREGIVER_SERVICE_END_NOTICE: "CAREGIVER_SERVICE_END_NOTICE";
        SERVICE_RECORD_REMINDER: "SERVICE_RECORD_REMINDER";
        SERVICE_RECORD_MISSED_DATES: "SERVICE_RECORD_MISSED_DATES";
        CLIENT_WELCOME: "CLIENT_WELCOME";
        SERVICE_START_REMINDER: "SERVICE_START_REMINDER";
        SERVICE_END_REMINDER: "SERVICE_END_REMINDER";
    }>>;
    targetClientStatus: z.ZodOptional<z.ZodOptional<z.ZodEnum<{
        pre_booking: "pre_booking";
        waiting: "waiting";
        active: "active";
        all: "all";
    }>>>;
    retryOnFailure: z.ZodOptional<z.ZodOptional<z.ZodBoolean>>;
}, z.core.$loose>;
export type CreateMessageTriggerRuleDto = z.infer<typeof createMessageTriggerRuleSchema>;
export type UpdateMessageTriggerRuleDto = z.infer<typeof updateMessageTriggerRuleSchema>;
/**
 * Body of `PUT /message-trigger-rules/:id/branch-activation`, the only way a
 * branch may change a global rule. Content fields stay read-only.
 */
export interface UpdateMessageTriggerRuleBranchActivationDto {
    isActive: boolean;
}
export type MessageTriggerJobStatus = "pending" | "processing"
/**
 * Set by the backend once a claimed job is actually delivering — the point of
 * no return after `processing`. It is not cancelable and to the user it reads
 * the same as `processing` ("발송 중").
 */
 | "dispatching" | "sent" | "failed" | "canceled"
/**
 * The job cannot be sent until something is configured (a missing template
 * value, an unlinked contact, ...). The reason is in the history row's
 * `errorMessage`; `POST /message-trigger-jobs/:id/resend` retries it.
 */
 | "needs_setup";
/** Response of `POST /message-trigger-jobs/:id/resend`. */
export interface ResendMessageTriggerJobResponse {
    id: string;
    /** Full job status after the resend attempt. */
    status: MessageTriggerJobStatus;
    reason: string | null;
}
export interface UpcomingMessageTriggerJobPayload {
    clientId?: number | null;
    clientName?: string | null;
    employeeId?: number | null;
    employeeName?: string | null;
    memberId: string;
    recipientName: string;
    recipientPhone: string;
    templateVariables: Record<string, string>;
    buttonUrl?: string | null;
}
export interface UpcomingMessageTriggerJob {
    id: string;
    /** Claim policy snapshot; absent on older servers or null before claiming. */
    processingDeadlineAt?: string | null;
    ruleId: string;
    ruleName: string;
    eventType: MessageTriggerEventType | null;
    offsetType: MessageTriggerOffsetType | null;
    offsetDays: number;
    recipientType: MessageTriggerRecipientType;
    recipientPhone: string | null;
    templateKey: MessageTriggerTemplateKey;
    status: MessageTriggerJobStatus;
    scheduledFor: string;
    sentAt: string | null;
    canceledAt: string | null;
    cancelReason: string | null;
    clientId: number | null;
    employeeScheduleId: number | null;
    payload: UpcomingMessageTriggerJobPayload;
    createdAt: string;
    updatedAt: string;
}
export type MessageLogStatus = "pending" | "sent" | "failed" | "canceled" | "needs_setup";
/** Which SMS automation safeguard level would refuse a resend of a `needs_setup` job. */
export type MessageResendBlockedBy = "rule" | "recipient" | "branch";
/** The entity whose automatic-SMS flag is off, when a resend is blocked at the `recipient` level. */
export type MessageResendBlockedRecipient = {
    kind: "client";
    id: number;
} | {
    kind: "employee";
    id: number;
} | {
    kind: "user";
    id: string;
};
export interface MessageLogRecord {
    id: number | string;
    provider: string;
    templateKey: string;
    triggerJobId: string | null;
    receiver: string;
    clientId: number | null;
    recipientPhone: string | null;
    messageBody: string;
    variables: Record<string, string>;
    status: MessageLogStatus;
    aligoMid: string | null;
    errorMessage: string | null;
    attempts: number;
    lastAttemptAt: string | null;
    nextRetryAt: string | null;
    createdAt: string;
    updatedAt: string;
    ruleId: string | null;
    ruleName: string | null;
    eventType: MessageTriggerEventType | null;
    offsetType: MessageTriggerOffsetType | null;
    offsetDays: number;
    scheduledFor: string | null;
    recipientType: MessageTriggerRecipientType | null;
    recipientName: string | null;
    clientName: string | null;
    employeeName: string | null;
    /** Failed SMS rows only: the newer retry-family attempt that actually landed. Drives the "재발송됨" label. */
    resentByLogId?: number | string | null;
    /** Failed SMS rows only: a retry-family member that makes the server refuse a manual retry (any blocker, landed or not). Disables [재발송] without changing the label. */
    retryBlockedByLogId?: number | string | null;
    /** Set only on `needs_setup` rows: the safeguard level that would refuse a resend, or null when it would pass. */
    resendBlockedBy?: MessageResendBlockedBy | null;
    /** With a `recipient` block: who has the flag off, when the server could tell. */
    resendBlockedRecipient?: MessageResendBlockedRecipient | null;
}
export type MessageTemplateVariableType = "text" | "phone" | "select" | "date" | "number" | "textarea";
export type MessageTemplateVariableOptionType = "custom" | "dataSource";
export interface MessageTemplateVariable {
    key: string;
    type: MessageTemplateVariableType;
    label: string;
    placeholder?: string;
    required: boolean;
    optionType?: MessageTemplateVariableOptionType;
    options?: string[];
    dataSource?: string;
    fallback?: string;
    min?: number;
    max?: number;
}
export interface RawMessageRecord {
    id: number;
    title: string;
    text: string;
    createdAt: Date;
    editedAt: Date | null;
}
export interface MessageRecord {
    id: number;
    title: string;
    text: string;
    createdAt: string;
    editedAt: string | null;
}
export interface CreateMessageRequest {
    title: string;
    text: string;
}
export interface UpdateMessageRequest {
    title: string;
    text: string;
}
export interface RawMessageTemplate {
    id: string;
    name: string;
    content: string;
    variables: MessageTemplateVariable[];
    createdAt: Date;
    updatedAt: Date;
}
export interface MessageTemplate {
    id: string;
    name: string;
    content: string;
    variables: MessageTemplateVariable[];
    createdAt: string;
    updatedAt: string;
}
export type MessageTemplateListResponse = MessageTemplate[];
export interface CreateMessageTemplateRequest {
    name: string;
    content: string;
    variables: MessageTemplateVariable[];
}
export interface UpdateMessageTemplateRequest {
    name?: string;
    content?: string;
    variables?: MessageTemplateVariable[];
}
export type MessageDeliverySmsType = "AUTO" | "SMS" | "LMS";
export type MessageDeliveryTriggerType = "immediate" | "scheduled";
export type MessageDeliveryResolvedSmsType = "SMS" | "LMS";
export type MessageDeliveryProviderSmsType = "SMS" | "LMS" | "MMS";
export interface MessageDeliverySmsDuplicateDecision {
    confirmed: true;
    checkedAt: string;
    matchIds: number[];
    /** Optional on legacy input; the server requires a matching hash under ON. */
    payloadHash?: string;
}
export interface MessageDeliverySmsDuplicateCheckResponse {
    checkedAt: string;
    matchIds: number[];
    latestSentAt: string | null;
    payloadHash: string;
}
export type MessageDeliverySmsDuplicateCheckRequest = SendMessageDeliverySmsRequest;
export type MessageDeliverySmsTemplateRef = {
    kind: "system";
    key: SystemTemplateKey;
} | {
    kind: "branch";
    id: string;
};
export interface SendMessageDeliverySmsRequest {
    templateRef?: MessageDeliverySmsTemplateRef;
    receiver: string;
    message: string;
    title?: string;
    recipientName?: string;
    /** Optional client association; the backend resolves and verifies the branch-owned recipient. */
    clientId?: number | null;
    /** Optional employee association; the employee must be active in the selected branch. */
    employeeId?: number | null;
    msgType?: MessageDeliverySmsType;
    triggerType?: MessageDeliveryTriggerType;
    scheduledDate?: string;
    scheduledTime?: string;
    testMode?: boolean;
    idempotencyKey?: string;
    duplicateDecision?: MessageDeliverySmsDuplicateDecision;
}
export interface SendMessageDeliverySmsSentResponse {
    provider: "aligo_sms";
    triggerType: MessageDeliveryTriggerType;
    request: {
        senderPhone?: string;
        receiver: string;
        msgType: MessageDeliveryResolvedSmsType;
        scheduledAt?: string;
        testMode: boolean;
    };
    result: {
        resultCode: number;
        message: string;
        msgId?: number;
        successCount?: number;
        errorCount?: number;
        msgType?: MessageDeliveryProviderSmsType;
    };
}
export interface SendMessageDeliverySmsQueueResponse {
    provider: "aligo_sms";
    triggerType: MessageDeliveryTriggerType;
    request: {
        senderPhone?: string;
        receiver: string;
        msgType: MessageDeliverySmsType;
        testMode: boolean;
        idempotencyKey: string;
    };
    outcome: "queued" | "deferred" | "canceled" | "mixed";
    items: Array<{
        jobId: string;
        messageLogId: number;
        recipientPhone: string;
        status: "queued" | "deferred" | "canceled";
        scheduledAt: string;
        reason: string | null;
    }>;
}
export type SendMessageDeliverySmsResponse = SendMessageDeliverySmsSentResponse | SendMessageDeliverySmsQueueResponse;
export declare const MESSAGE_SENDER_APPROVAL_STATUSES: readonly ["not_requested", "pending", "approved"];
export type MessageSenderApprovalStatus = (typeof MESSAGE_SENDER_APPROVAL_STATUSES)[number];
export interface MessageSenderApprovalResponse {
    approvalStatus: MessageSenderApprovalStatus;
    isApproved: boolean;
    canRequest: boolean;
    requestedAt: string | null;
    approvedAt: string | null;
}
export interface MessageAutomationPolicyRow {
    id: string;
    label: string;
    value: string;
}
export interface MessageAutomationPolicy {
    id: string;
    title: string;
    description: string;
    active: boolean;
    requiresApproval: boolean;
    rows: MessageAutomationPolicyRow[];
}
export interface MessageAutomationPastTriggerConfig {
    sendIntervalMinutes: number;
    ruleOrder: string[];
}
export declare const MESSAGE_SETTINGS_POLICY_IDS: readonly ["trigger-dispatch", "trigger-job-retry", "sms-retry", "past-trigger", "service-feedback-link", "duplicate-send-confirmation"];
export type MessageSettingsPolicyId = (typeof MESSAGE_SETTINGS_POLICY_IDS)[number];
export declare const STORED_MESSAGE_SETTINGS_POLICY_IDS: readonly ["trigger-dispatch", "trigger-job-retry", "sms-retry", "past-trigger", "duplicate-send-confirmation"];
export type StoredMessageSettingsPolicyId = (typeof STORED_MESSAGE_SETTINGS_POLICY_IDS)[number];
export declare const SERVICE_RECORD_LINK_RULE_ID = "system:service_record_link";
export interface MessageSettingsPolicyActivation {
    policyId: StoredMessageSettingsPolicyId;
    enabled: boolean;
}
export interface MessageAutomationPoliciesResponse {
    policies: MessageAutomationPolicy[];
    pastTriggerConfig: MessageAutomationPastTriggerConfig;
    policyActivations?: Partial<Record<MessageSettingsPolicyId, boolean>>;
}
export interface SystemAdminBranchUser {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    role: string | null;
}
export interface SystemAdminBranchMessageSenderApproval {
    approvalStatus: MessageSenderApprovalStatus;
    requestedAt: string | null;
    approvedAt: string | null;
    requestedBy: SystemAdminBranchUser | null;
}
export interface SystemAdminBranchRequest {
    id: string;
    name: string;
    slug: string;
    region: string | null;
    district: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    isActive: boolean;
    createdAt: string | null;
    updatedAt: string | null;
    admin: SystemAdminBranchUser | null;
    /** @deprecated Release-1 alias of `admin`; removed in Release 2. Do not read. */
    owner?: SystemAdminBranchUser | null;
    messageSenderApproval: SystemAdminBranchMessageSenderApproval;
}
export declare const MESSAGE_POLICY_RECIPIENT_GROUPS: readonly ["CLIENT", "CAREGIVER", "STAFF"];
export type MessagePolicyRecipientGroup = typeof MESSAGE_POLICY_RECIPIENT_GROUPS[number];
export interface MessageAutomationPolicyConfiguration {
    schemaVersion: 1;
    dispatchCheckIntervalMinutes: number;
    defaultRuleSendTime: string;
    triggerRetryIntervalMinutes: number;
    processingReclaimMinutes: number;
    smsRetryIntervalMinutes: number;
    pastExpiryHours: number;
    pastSendIntervalMinutes: number;
    pastRuleOrder: string[];
    duplicateWindowHours: number;
    quietHours: {
        enabled: boolean;
        start: string;
        end: string;
        recipientGroups: MessagePolicyRecipientGroup[];
        action: "DEFER" | "CANCEL";
        timezone: "Asia/Seoul";
    };
}
export interface MessagePolicyWarning {
    code: "ORDER_ENTRY_PRUNED";
    ruleId: string;
}
export interface MessageAutomationPolicyConfigResponse {
    version: string | null;
    configuration: MessageAutomationPolicyConfiguration;
    permissions: {
        canRead: boolean;
        canWrite: boolean;
    };
    warnings: MessagePolicyWarning[];
}
export interface UpdateMessageAutomationPolicyConfigRequest {
    expectedVersion: string | null;
    configuration: MessageAutomationPolicyConfiguration;
}
export interface MessageAutomationPolicyPreviewResponse {
    version: string | null;
    deferredCount: number;
    canceledCount: number;
    reevaluateAt: string | null;
    futureProviderReservations: number;
    canEnableQuietHours: boolean;
    warnings: MessagePolicyWarning[];
}
export type CanceledAutomationRetryReason = "target_client_status_not_met" | "live_unsigned_contract" | "missing_birthday" | "missing_current_contract" | "current_contract_pdf_pending" | "pre_booking";
export interface CanceledAutomationRetryRoutine {
    id: string;
    label: string;
    eligible: boolean;
    unavailableReason: "dispatch_disabled" | "routine_disabled" | "unsupported" | null;
    recoverableReasons: readonly CanceledAutomationRetryReason[];
    enabled: boolean;
    enabledAt: string | null;
}
export interface CanceledAutomationRetrySettings {
    routines: CanceledAutomationRetryRoutine[];
    canManageActivation: boolean;
}
export interface UpdateCanceledAutomationRetryRequest {
    enabled: boolean;
}
