import { SERVICE_END_NOTICE_SMS_TITLE } from "./service-end-notice-message";

export enum MessageTriggerEventType {
    CLIENT_CREATED = "CLIENT_CREATED",
    SERVICE_START = "SERVICE_START",
    SERVICE_END = "SERVICE_END",
    EMPLOYEE_ASSIGNED = "EMPLOYEE_ASSIGNED",
}

export enum MessageTriggerOffsetType {
    IMMEDIATE = "IMMEDIATE",
    SAME_DAY = "SAME_DAY",
    BEFORE_DAYS = "BEFORE_DAYS",
    AFTER_DAYS = "AFTER_DAYS",
}

export enum MessageTriggerRecipientType {
    CLIENT = "CLIENT",
    PRIMARY_EMPLOYEE = "PRIMARY_EMPLOYEE",
    SECONDARY_EMPLOYEE = "SECONDARY_EMPLOYEE",
}

/**
 * 대상 고객 상태 (규칙 메시지-04). `all` sends to every client; the other values
 * only send while the client's effective service status equals the value.
 */
export const MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES = ["all", "pre_booking", "waiting", "active"] as const;
export type MessageTriggerTargetClientStatus = (typeof MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES)[number];
export const DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS: MessageTriggerTargetClientStatus = "all";
export const DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE = true;

export function isMessageTriggerTargetClientStatus(
    value: unknown,
): value is MessageTriggerTargetClientStatus {
    return typeof value === "string"
        && (MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES as readonly string[]).includes(value);
}

export enum MessageTriggerTemplateKey {
    CAREGIVER_SERVICE_START_NOTICE = "CAREGIVER_SERVICE_START_NOTICE",
    CAREGIVER_SERVICE_END_NOTICE = "CAREGIVER_SERVICE_END_NOTICE",
    CLIENT_WELCOME = "CLIENT_WELCOME",
    SERVICE_START_REMINDER = "SERVICE_START_REMINDER",
    SERVICE_INFO = "SERVICE_INFO",
    SERVICE_END_REMINDER = "SERVICE_END_REMINDER",
    EMPLOYEE_ASSIGNED = "EMPLOYEE_ASSIGNED",
    SERVICE_RECORD_LINK = "SERVICE_RECORD_LINK",
    SERVICE_RECORD_REMINDER = "SERVICE_RECORD_REMINDER",
    SERVICE_RECORD_MISSED_DATES = "SERVICE_RECORD_MISSED_DATES",
    CLIENT_GREETING = "CLIENT_GREETING",
    PRICE_INFO = "PRICE_INFO",
    REMINDER = "REMINDER",
    THANKS = "THANKS",
    SURVEY = "SURVEY",
    INFO = "INFO",
    SERVICE_END_NOTICE = "SERVICE_END_NOTICE",
}

/** Reserved job identity, never an automatic template or public setting. */
export const MANUAL_SMS_TEMPLATE_KEY = "MANUAL_SMS";
export type MessageTriggerJobTemplateKey = MessageTriggerTemplateKey | typeof MANUAL_SMS_TEMPLATE_KEY;
export const MANUAL_SMS_RULE_PREFIX = "system:manual-sms:";

/**
 * Persisted rules and jobs may still contain these keys. Keep the wire values
 * readable, but never expose or deliver them as active templates.
 */
export const RETIRED_FIXED_EVENT_TEMPLATE_KEYS = [
    MessageTriggerTemplateKey.CLIENT_WELCOME,
    MessageTriggerTemplateKey.SERVICE_START_REMINDER,
    MessageTriggerTemplateKey.SERVICE_END_REMINDER,
    MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
] as const;

export function isRetiredFixedEventTemplate(
    templateKey: unknown,
): boolean {
    return RETIRED_FIXED_EVENT_TEMPLATE_KEYS.some(key => key === templateKey);
}

/** Templates whose variables and recipient can be produced by the generic rule engine. */
export const CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS: readonly MessageTriggerTemplateKey[] = [
    MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
    MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE,
    MessageTriggerTemplateKey.SERVICE_INFO,
    MessageTriggerTemplateKey.CLIENT_GREETING,
    MessageTriggerTemplateKey.PRICE_INFO,
    MessageTriggerTemplateKey.REMINDER,
    MessageTriggerTemplateKey.THANKS,
    MessageTriggerTemplateKey.SURVEY,
    MessageTriggerTemplateKey.INFO,
    MessageTriggerTemplateKey.SERVICE_END_NOTICE,
];

export function isConfigurableSmsTriggerTemplate(
    templateKey: unknown,
): boolean {
    return CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS.some(key => key === templateKey);
}

export const AGENT_SMS_RULE_ID_PREFIX = "agent-sms:";
export const AGENT_SMS_RETRY_DEDUPE_KEY_PREFIX = "agent-sms-retry:";

export type SupportedTriggerProvider = "sms";

// Free pairing: every SMS (system-template) trigger may fire on any client lifecycle event.
const CLIENT_EVENT_TYPES = [
    MessageTriggerEventType.CLIENT_CREATED,
    MessageTriggerEventType.SERVICE_START,
    MessageTriggerEventType.SERVICE_END,
];

export interface MessageTriggerTemplateVariable {
    key: string;
    label: string;
}

export interface MessageTriggerTemplateCatalogItem {
    key: MessageTriggerTemplateKey;
    name: string;
    description: string;
    allowedEventTypes: MessageTriggerEventType[];
    allowedRecipientTypes: MessageTriggerRecipientType[];
    requiredVariables: MessageTriggerTemplateVariable[];
    providers: Partial<Record<SupportedTriggerProvider, { templateKey: string }>>;
}

export const EVENT_RECIPIENT_OPTIONS: Record<
    MessageTriggerEventType,
    readonly MessageTriggerRecipientType[]
> = {
    [MessageTriggerEventType.CLIENT_CREATED]: [MessageTriggerRecipientType.CLIENT],
    [MessageTriggerEventType.SERVICE_START]: [MessageTriggerRecipientType.CLIENT, MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE],
    [MessageTriggerEventType.SERVICE_END]: [MessageTriggerRecipientType.CLIENT, MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE],
    [MessageTriggerEventType.EMPLOYEE_ASSIGNED]: [
        MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
        MessageTriggerRecipientType.SECONDARY_EMPLOYEE,
    ],
};

export const EVENT_OFFSET_OPTIONS: Record<
    MessageTriggerEventType,
    readonly MessageTriggerOffsetType[]
> = {
    [MessageTriggerEventType.CLIENT_CREATED]: [
        MessageTriggerOffsetType.IMMEDIATE,
        MessageTriggerOffsetType.AFTER_DAYS,
    ],
    [MessageTriggerEventType.SERVICE_START]: [
        MessageTriggerOffsetType.SAME_DAY,
        MessageTriggerOffsetType.BEFORE_DAYS,
        MessageTriggerOffsetType.AFTER_DAYS,
    ],
    [MessageTriggerEventType.SERVICE_END]: [
        MessageTriggerOffsetType.SAME_DAY,
        MessageTriggerOffsetType.BEFORE_DAYS,
        MessageTriggerOffsetType.AFTER_DAYS,
    ],
    [MessageTriggerEventType.EMPLOYEE_ASSIGNED]: [MessageTriggerOffsetType.IMMEDIATE],
};

export const MESSAGE_TRIGGER_TEMPLATE_CATALOG: Record<
    MessageTriggerTemplateKey,
    MessageTriggerTemplateCatalogItem
> = {
    [MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE]: {
        key: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
        name: "제공인력 서비스 시작 안내",
        description: "배정 일정 기준 제공인력 안내",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_START, MessageTriggerEventType.SERVICE_END],
        allowedRecipientTypes: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE],
        requiredVariables: [
            { key: "employeeName", label: "제공인력명" }, { key: "clientName", label: "고객명" },
            { key: "serviceStartDate", label: "배정 일정" }, { key: "branchName", label: "지점명" },
        ],
        providers: { sms: { templateKey: "CAREGIVER_SERVICE_START_NOTICE" } },
    },
    [MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE]: {
        key: MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE,
        name: "제공인력 서비스 종료 안내",
        description: "배정 일정 기준 제공인력 안내",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_START, MessageTriggerEventType.SERVICE_END],
        allowedRecipientTypes: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE],
        requiredVariables: [
            { key: "employeeName", label: "제공인력명" }, { key: "clientName", label: "고객명" },
            { key: "serviceEndDate", label: "배정 일정" }, { key: "branchName", label: "지점명" },
        ],
        providers: { sms: { templateKey: "CAREGIVER_SERVICE_END_NOTICE" } },
    },
    [MessageTriggerTemplateKey.CLIENT_WELCOME]: {
        key: MessageTriggerTemplateKey.CLIENT_WELCOME,
        name: "고객 등록 안내",
        description: "고객 등록 직후 또는 등록 후 N일 뒤 발송하는 안내 메시지",
        allowedEventTypes: [MessageTriggerEventType.CLIENT_CREATED],
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "clientName", label: "고객명" },
            { key: "registrationDate", label: "등록일" },
            { key: "serviceType", label: "서비스 타입" },
        ],
        providers: {},
    },
    [MessageTriggerTemplateKey.SERVICE_START_REMINDER]: {
        key: MessageTriggerTemplateKey.SERVICE_START_REMINDER,
        name: "서비스 시작 알림",
        description: "서비스 시작 전후 기준으로 고객에게 발송하는 안내 메시지",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_START],
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "clientName", label: "고객명" },
            { key: "serviceStartDate", label: "서비스 시작일" },
            { key: "timingText", label: "발송 기준 문구" },
        ],
        providers: {},
    },
    [MessageTriggerTemplateKey.SERVICE_INFO]: {
        key: MessageTriggerTemplateKey.SERVICE_INFO,
        name: "서비스 안내",
        description: "서비스 시작 전 주요 안내사항을 고객에게 SMS로 발송하는 메시지",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "name", label: "산모님 성함" },
        ],
        providers: {
            sms: { templateKey: "SERVICE_INFO" },
        },
    },
    [MessageTriggerTemplateKey.SERVICE_END_REMINDER]: {
        key: MessageTriggerTemplateKey.SERVICE_END_REMINDER,
        name: "서비스 종료 알림",
        description: "서비스 종료 전후 기준으로 고객에게 발송하는 메시지",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_END],
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "clientName", label: "고객명" },
            { key: "serviceEndDate", label: "서비스 종료일" },
            { key: "timingText", label: "발송 기준 문구" },
        ],
        providers: {},
    },
    [MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED]: {
        key: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        name: "제공인력 배정 알림",
        description: "제공인력이 고객에게 배정될 때 제공인력에게 발송하는 메시지",
        allowedEventTypes: [MessageTriggerEventType.EMPLOYEE_ASSIGNED],
        allowedRecipientTypes: [
            MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            MessageTriggerRecipientType.SECONDARY_EMPLOYEE,
        ],
        requiredVariables: [
            { key: "employeeName", label: "제공인력명" },
            { key: "clientName", label: "고객명" },
            { key: "serviceStartDate", label: "서비스 시작일" },
        ],
        providers: {},
    },
    [MessageTriggerTemplateKey.SERVICE_RECORD_LINK]: {
        key: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
        name: "제공기록지 작성 링크",
        description: "서비스 시작일 오후 3시에 제공인력에게 제공기록지 작성 링크를 SMS로 발송합니다.",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_START],
        allowedRecipientTypes: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE],
        requiredVariables: [
            { key: "employeeName", label: "제공인력명" },
            { key: "clientName", label: "고객명" },
            { key: "serviceStartDate", label: "서비스 시작일" },
            { key: "serviceRecordUrl", label: "제공기록지 링크" },
        ],
        providers: {
            sms: { templateKey: "SERVICE_RECORD_LINK" },
        },
    },
    [MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER]: {
        key: MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER,
        name: "제공기록지 미작성 알림",
        description: "기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_START],
        allowedRecipientTypes: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE],
        requiredVariables: [
            { key: "employeeName", label: "관리사님 성함" },
            { key: "clientName", label: "산모님 성함" },
            { key: "missedDate", label: "미제출 날짜" },
        ],
        providers: {
            sms: { templateKey: "SERVICE_RECORD_REMINDER" },
        },
    },
    [MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES]: {
        key: MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES,
        name: "제공기록지 미제출 날짜 안내",
        description: "서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_END],
        allowedRecipientTypes: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE],
        requiredVariables: [
            { key: "employeeName", label: "관리사님 성함" },
            { key: "clientName", label: "산모님 성함" },
            { key: "missedDates", label: "미제출 날짜 목록" },
        ],
        providers: {
            sms: { templateKey: "SERVICE_RECORD_MISSED_DATES" },
        },
    },
    [MessageTriggerTemplateKey.CLIENT_GREETING]: {
        key: MessageTriggerTemplateKey.CLIENT_GREETING,
        name: "인사 메시지",
        description: "신규 고객 등록 직후 발송하는 인사 메시지 (SMS)",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [],
        providers: {
            sms: { templateKey: "GREETING" },
        },
    },
    [MessageTriggerTemplateKey.PRICE_INFO]: {
        key: MessageTriggerTemplateKey.PRICE_INFO,
        name: "비용 안내",
        description: "고객에게 비용·계좌 정보를 SMS로 발송",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "name", label: "산모님 성함" },
            { key: "weeks", label: "주수" },
            { key: "duration", label: "이용일수" },
            { key: "type", label: "바우처 유형" },
            { key: "fullPrice", label: "총 금액" },
            { key: "grant", label: "정부지원금" },
            { key: "actualPrice", label: "본인부담금" },
            { key: "bankName", label: "입금 은행" },
            { key: "accNum", label: "계좌번호" },
        ],
        providers: {
            sms: { templateKey: "PRICE_INFO" },
        },
    },
    [MessageTriggerTemplateKey.REMINDER]: {
        key: MessageTriggerTemplateKey.REMINDER,
        name: "리마인드",
        description: "고객에게 일정 리마인드를 SMS로 발송",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [{ key: "name", label: "산모님 성함" }],
        providers: {
            sms: { templateKey: "REMINDER" },
        },
    },
    [MessageTriggerTemplateKey.THANKS]: {
        key: MessageTriggerTemplateKey.THANKS,
        name: "예약 완료(입금 확인)",
        description: "고객에게 예약 완료/입금 확인 메시지를 SMS로 발송",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [{ key: "name", label: "산모님 성함" }],
        providers: {
            sms: { templateKey: "THANKS" },
        },
    },
    [MessageTriggerTemplateKey.SERVICE_END_NOTICE]: {
        key: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
        name: SERVICE_END_NOTICE_SMS_TITLE,
        description: "서비스 종료 후 바우처 산모에게 본인부담금 영수증 다운로드 링크를 SMS로 발송",
        allowedEventTypes: [MessageTriggerEventType.SERVICE_END],
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [
            { key: "name", label: "산모님 성함" },
            { key: "receiptUrl", label: "영수증 링크" },
        ],
        providers: {
            sms: { templateKey: "SERVICE_END_NOTICE" },
        },
    },
    [MessageTriggerTemplateKey.SURVEY]: {
        key: MessageTriggerTemplateKey.SURVEY,
        name: "모니터링 설문",
        description: "고객에게 모니터링 설문 안내를 SMS로 발송",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [{ key: "name", label: "산모님 성함" }],
        providers: {
            sms: { templateKey: "SURVEY" },
        },
    },
    [MessageTriggerTemplateKey.INFO]: {
        key: MessageTriggerTemplateKey.INFO,
        name: "정보 요청",
        description: "고객에게 정보 안내 메시지를 SMS로 발송",
        allowedEventTypes: CLIENT_EVENT_TYPES,
        allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
        requiredVariables: [],
        providers: {
            sms: { templateKey: "INFO" },
        },
    },
};

export function getMessageTriggerTemplateCatalog(
    provider: SupportedTriggerProvider,
): MessageTriggerTemplateCatalogItem[] {
    return Object.values(MESSAGE_TRIGGER_TEMPLATE_CATALOG).filter(
        (item) => item.providers[provider],
    );
}

export function isCompatibleMessageTriggerTemplate(params: {
    templateKey: MessageTriggerTemplateKey;
    eventType: MessageTriggerEventType;
    recipientType: MessageTriggerRecipientType;
}): boolean {
    const item = MESSAGE_TRIGGER_TEMPLATE_CATALOG[params.templateKey];
    return (
        !!item && item.allowedEventTypes.includes(params.eventType) &&
        item.allowedRecipientTypes.includes(params.recipientType)
    );
}

export function isCaregiverTriggerTemplate(key: unknown): key is MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE | MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE {
    return key === MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE || key === MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE;
}

/** Safe lookup keeps private job keys out of the public template registry. */
export function findMessageTriggerTemplate(key: unknown): MessageTriggerTemplateCatalogItem | undefined {
    return Object.values(MESSAGE_TRIGGER_TEMPLATE_CATALOG).find(item => item.key === key);
}
