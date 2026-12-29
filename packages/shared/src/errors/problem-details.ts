/**
 * Public problem-details contract shared by browser and server code.
 *
 * This module deliberately has no runtime dependencies.  In particular, the
 * parser is a small allow-list validator instead of a Zod schema so the
 * backend can vendor the file without pulling the shared package's UI
 * dependencies into its runtime bundle.
 */

export type ErrorLocale = "ko-KR" | "en-US";

export type ProblemCode =
    | "REQUEST_INVALID"
    | "VALIDATION_FAILED"
    | "AUTH_REQUIRED"
    | "ACCESS_DENIED"
    | "RECEIPT_TEMPLATE_UNAVAILABLE"
    | "MESSAGE_SENDER_NOT_APPROVED"
    | "RESOURCE_NOT_FOUND"
    | "REQUEST_CONFLICT"
    | "METHOD_NOT_ALLOWED"
    | "REQUEST_EXPIRED"
    | "PAYLOAD_TOO_LARGE"
    | "MEDIA_TYPE_UNSUPPORTED"
    | "REQUEST_RATE_LIMITED"
    | "INTERNAL_ERROR"
    | "DEPENDENCY_UNAVAILABLE"
    | "UPSTREAM_INVALID_RESPONSE"
    | "UPSTREAM_TIMEOUT"
    | "CONTRACT_ALREADY_SIGNED"
    | "MESSAGE_SEND_NOT_STARTED"
    | "MESSAGE_SEND_UNCONFIRMED"
    | "MESSAGE_SEND_PARTIAL"
    | "MESSAGE_SEND_REJECTED"
    | "MESSAGE_SEND_ALREADY_REQUESTED"
    | "MESSAGE_REQUEST_KEY_CONFLICT"
    | "MESSAGE_RESEND_DELIVERY_UNCONFIRMED"
    | "MESSAGE_DEFAULT_RULE_DELETE_BLOCKED"
    // Registered client/employee codes (EM-CAT-01 satisfied; spec examples are illustrative). BJJ-319 reconciliation 2026-09-14.
    | "CLIENT_SERVICE_PERIOD_INVALID"
    | "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE"
    | "CLIENT_DURATION_OUT_OF_RANGE"
    | "CLIENT_DURATION_NEEDS_SERVICE_PERIOD"
    | "CLIENT_SERVICE_STATUS_INVALID"
    | "CLIENT_AREA_UNAVAILABLE"
    | "CLIENT_RETENTION_BLOCKED"
    | "CLIENT_SESSION_CUT_FIELDS_LOCKED"
    | "CLIENT_PHONE_ALREADY_REGISTERED"
    | "EMPLOYEE_PHONE_ALREADY_REGISTERED"
    | "EMPLOYEE_PHONE_HELD_BY_DELETED"
    | "EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED"
    // Registered assignment codes (EM-CAT-01; SERVICE_RECORD_WRITE_TARGET_CHANGED keeps its shipped identifier per EM-CAT-03). BJJ-319 phase 4b.
    | "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE"
    | "SERVICE_RECORD_WRITE_TARGET_CHANGED"
    // Registered employee-schedule codes (EM-CAT-03). BJJ-319 phase 4c-1.
    | "EMPLOYEE_SCHEDULE_OVERLAP"
    | "SCHEDULE_RETENTION_BLOCKED"
    // Registered schedule-change codes (EM-CAT-03). BJJ-319 phase 4c-2.
    | "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE"
    | "INVALID_SCHEDULE_DATE"
    | "ALL_SESSIONS_SUBMITTED"
    | "REQUEST_NOT_PENDING"
    | "REQUEST_STALE"
    // Registered service-record period-lock codes (thrown by validatePeriodChange; shipped identifiers verbatim).
    | "SERVICE_RECORD_FINALIZED"
    | "SERVICE_RECORD_IN_HOUSE"
    | "SERVICE_RECORD_START_DATE_LOCKED"
    | "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION"
    | "CLIENT_END_DATE_CHANGE_STALE"
    | "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED"
    | "CLIENT_END_DATE_NOT_SERVICE_DAY"
    | "CLIENT_END_DATE_SESSION_COUNT_MISMATCH"
    | "SERVICE_RECORD_END_DATE_REQUIRED"
    | "SERVICE_RECORD_DURATION_REQUIRED"
    | "SERVICE_RECORD_DURATION_CANNOT_DECREASE"
    // Registered contract-send guard codes (EM-CAT-03). BJJ-319 phase 5-1.
    | "CLIENT_ASSIGNMENT_REQUIRED"
    | "DOCUMENT_PROVIDER_MISMATCH"
    | "CLIENT_SERVICE_TERMINATED"
    // Registered eformsign tombstone codes (EM-CAT-03; shipped identifiers verbatim). BJJ-319 phase 5-3a.
    | "EFORMSIGN_CREDENTIALS_SERVER_ONLY"
    | "EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY"
    // Registered headless dispatch codes (EM-CAT-03; SCREAMING counterparts of the
    // dispatch reason tokens, which stay as compatibility aliases). BJJ-319 phase 5-4a.
    | "INVALID_CUSTOMER_PHONE"
    | "INVALID_PROVIDER_PHONE"
    | "DOCUMENT_DISPATCH_IN_PROGRESS"
    | "DOCUMENT_LOCK_UNAVAILABLE"
    | "DOCUMENT_LOCK_LOST"
    | "DUPLICATE_PENDING_DOCUMENT"
    | "DISPATCH_ALREADY_ACCEPTED"
    | "DISPATCH_UNCERTAIN"
    | "REMOTE_DOCUMENT_UNCONFIRMED"
    | "DOCUMENT_LOCAL_PERSIST_FAILED"
    | "DOCUMENT_DISPATCH_FAILED"
    // Registered headless finalize codes (EM-CAT-03; counterparts of the finalize
    // reason tokens and vendor outcomes, which stay as compatibility aliases).
    // BJJ-319 phase 5-4b.
    | "DOCUMENT_FINALIZE_IN_PROGRESS"
    | "EFORMSIGN_TERMINAL_FAILURE"
    | "DOCUMENT_FINALIZE_UNCONFIRMED"
    | "DOCUMENT_FINALIZE_FAILED"
    // Registered completion end-date guard: the end date is before the start
    // date the contract prints; refused before anything is written (review fix).
    | "CONTRACT_END_DATE_BEFORE_START"
    // Registered account-state and reset-link codes (EM-CAT-03; shipped auth
    // identifiers formalized — frontend/mobile login modals and the shared
    // reset-password error map already key on these). BJJ-319 phase 6d2.
    | "PENDING_APPROVAL"
    | "ACCOUNT_REJECTED"
    | "ACCOUNT_PROFILE_INCOMPLETE"
    | "NO_ACCESSIBLE_BRANCH"
    | "AUTH_RESET_TOKEN_INVALID"
    | "AUTH_RESET_TOKEN_EXPIRED"
    | "AUTH_RESET_TOKEN_USED"
    // Registered holiday-calendar codes (branch holiday overrides). Status equals the catalog status.
    | "HOLIDAY_NAME_REQUIRED"
    | "HOLIDAY_NOT_WEEKDAY"
    | "HOLIDAY_DATE_IN_PAST"
    | "HOLIDAY_YEAR_UNSUPPORTED"
    | "HOLIDAY_ALREADY_PUBLIC"
    | "HOLIDAY_NOT_PUBLIC"
    | "HOLIDAY_OVERRIDE_EXISTS"
    // Registered assignment-unavailable advisory (safe HTTP 400; dev-side addition).
    | "EMPLOYEE_ASSIGNMENT_UNAVAILABLE";

export type ProblemOutcome =
    | "NOT_APPLIED"
    | "FAILED"
    | "PARTIALLY_APPLIED"
    | "UNKNOWN";

export type RecoveryAction = "CHECK_STATUS" | "NONE";
export type RetryMode = "NEVER";
export type ProblemErrorCode =
    | "REQUIRED"
    | "INVALID_FORMAT"
    | "OUT_OF_RANGE"
    | "INVALID_VALUE"
    | "UNEXPECTED_FIELD";
export type ProblemErrorLocation = "body" | "query" | "path" | "custom";
export type ApiErrorOrigin = "server" | "transport" | "client";
export type ApiOperation = "read" | "mutation";

export interface ProblemError {
    pointer: string;
    code: ProblemErrorCode;
    detail: string;
    location?: ProblemErrorLocation;
}

export interface ProblemRecovery {
    action: RecoveryAction;
    retry: {
        mode: RetryMode;
    };
}

/**
 * `params` is intentionally empty in version one.  It is retained as an
 * extension point, but accepting values here would make server diagnostics a
 * public data channel before a future version defines those values safely.
 */
export interface ProblemDetails {
    type: string;
    title: string;
    status: number;
    detail: string;
    code: ProblemCode;
    requestId: string;
    params?: Record<string, never>;
    errors?: ProblemError[];
    outcome?: ProblemOutcome;
    operationId?: string;
    recovery?: ProblemRecovery;
    /** Plain text only: consumers must never render this name as HTML. */
    deletedEmployee?: { id: number; name: string };
    /** finalized: the household has a finalized case, so its sessions can only move with the new start. */
    startDateLock?: { serviceStarted: boolean; recordedSessionCount: number; finalized?: true };
    serviceDateReason?: "OUT_OF_RANGE" | "NOT_SERVICE_DAY" | "TAKEN" | "BEFORE_PREVIOUS" | "AFTER_NEXT" | "NO_ROOM_FOR_GAP";
}

export interface ProblemCatalogEntry {
    code: ProblemCode;
    type: string;
    /** Canonical status used when a caller does not provide one. */
    status: number;
    /** Every status accepted by the public contract for this code. */
    statuses: readonly number[];
    /** Alias kept descriptive for backend consumers that prefer this name. */
    allowedStatuses: readonly number[];
    title: Readonly<Record<ErrorLocale, string>>;
    detail: Readonly<Record<ErrorLocale, string>>;
    fieldErrors: Readonly<Record<ErrorLocale, Readonly<Record<ProblemErrorCode, string>>>>;
}

export interface CreateProblemDetailsInput {
    code: ProblemCode;
    requestId: string;
    locale?: ErrorLocale;
    status?: number;
    params?: Record<string, never>;
    errors?: ProblemError[];
    outcome?: ProblemOutcome;
    operationId?: string;
    recovery?: ProblemRecovery;
}

export interface NormalizeApiErrorOptions {
    operation?: ApiOperation;
    locale?: ErrorLocale;
}

export interface NormalizedApiError {
    origin: ApiErrorOrigin;
    verified: boolean;
    message: string;
    canceled: boolean;
    /** True only when a read cancellation should be hidden from the UI. */
    suppress: boolean;
    problem?: ProblemDetails;
    status?: number;
    originalCode?: string;
    originalType?: string;
    outcome?: ProblemOutcome;
    recovery?: ProblemRecovery;
    /** Non-enumerable compatibility aliases for UI callers. */
    isCanceled?: boolean;
    shouldSuppress?: boolean;
}

export interface ResolveProblemMessageOptions {
    locale?: ErrorLocale;
    operation?: ApiOperation;
}

export const PROBLEM_TYPE_BASE_URI =
    "https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#";

const DEFAULT_LOCALE: ErrorLocale = "ko-KR";
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_POINTER_LENGTH = 512;
const MAX_ORIGINAL_TEXT_LENGTH = 512;
const MAX_DELETED_EMPLOYEE_NAME_LENGTH = 100;
const MAX_START_DATE_LOCK_SESSION_COUNT = 10000;
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const RFC6901_POINTER_PATTERN = /^(?:\/(?:[^~/]|~[01])*)*$/;

const PROBLEM_CODES: readonly ProblemCode[] = [
    "REQUEST_INVALID",
    "VALIDATION_FAILED",
    "AUTH_REQUIRED",
    "ACCESS_DENIED",
    "RECEIPT_TEMPLATE_UNAVAILABLE",
    "MESSAGE_SENDER_NOT_APPROVED",
    "RESOURCE_NOT_FOUND",
    "REQUEST_CONFLICT",
    "METHOD_NOT_ALLOWED",
    "REQUEST_EXPIRED",
    "PAYLOAD_TOO_LARGE",
    "MEDIA_TYPE_UNSUPPORTED",
    "REQUEST_RATE_LIMITED",
    "INTERNAL_ERROR",
    "DEPENDENCY_UNAVAILABLE",
    "UPSTREAM_INVALID_RESPONSE",
    "UPSTREAM_TIMEOUT",
    "CONTRACT_ALREADY_SIGNED",
    "MESSAGE_SEND_NOT_STARTED",
    "MESSAGE_SEND_UNCONFIRMED",
    "MESSAGE_SEND_PARTIAL",
    "MESSAGE_SEND_REJECTED",
    "MESSAGE_SEND_ALREADY_REQUESTED",
    "MESSAGE_REQUEST_KEY_CONFLICT",
    "MESSAGE_RESEND_DELIVERY_UNCONFIRMED",
    "MESSAGE_DEFAULT_RULE_DELETE_BLOCKED",
    // Registered client/employee codes (EM-CAT-01 satisfied; spec examples are illustrative). BJJ-319 reconciliation 2026-09-14.
    "CLIENT_SERVICE_PERIOD_INVALID",
    "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE",
    "CLIENT_DURATION_OUT_OF_RANGE",
    "CLIENT_DURATION_NEEDS_SERVICE_PERIOD",
    "CLIENT_SERVICE_STATUS_INVALID",
    "CLIENT_AREA_UNAVAILABLE",
    "CLIENT_RETENTION_BLOCKED",
    "CLIENT_SESSION_CUT_FIELDS_LOCKED",
    "CLIENT_PHONE_ALREADY_REGISTERED",
    "EMPLOYEE_PHONE_ALREADY_REGISTERED",
    "EMPLOYEE_PHONE_HELD_BY_DELETED",
    "EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED",
    // Registered assignment codes (EM-CAT-01; SERVICE_RECORD_WRITE_TARGET_CHANGED keeps its shipped identifier per EM-CAT-03). BJJ-319 phase 4b.
    "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE",
    "SERVICE_RECORD_WRITE_TARGET_CHANGED",
    // Registered employee-schedule codes (EM-CAT-03). BJJ-319 phase 4c-1.
    "EMPLOYEE_SCHEDULE_OVERLAP",
    "SCHEDULE_RETENTION_BLOCKED",
    // Registered schedule-change codes (EM-CAT-03). BJJ-319 phase 4c-2.
    "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE",
    "INVALID_SCHEDULE_DATE",
    "ALL_SESSIONS_SUBMITTED",
    "REQUEST_NOT_PENDING",
    "REQUEST_STALE",
    // Registered service-record period-lock codes (thrown by validatePeriodChange; shipped identifiers verbatim).
    "SERVICE_RECORD_FINALIZED",
    "SERVICE_RECORD_IN_HOUSE",
    "SERVICE_RECORD_START_DATE_LOCKED",
    "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION",
    "CLIENT_END_DATE_CHANGE_STALE",
    "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED",
    "CLIENT_END_DATE_NOT_SERVICE_DAY",
    "CLIENT_END_DATE_SESSION_COUNT_MISMATCH",
    "SERVICE_RECORD_END_DATE_REQUIRED",
    "SERVICE_RECORD_DURATION_REQUIRED",
    "SERVICE_RECORD_DURATION_CANNOT_DECREASE",
    // Registered contract-send guard codes (EM-CAT-03). BJJ-319 phase 5-1.
    "CLIENT_ASSIGNMENT_REQUIRED",
    "DOCUMENT_PROVIDER_MISMATCH",
    "CLIENT_SERVICE_TERMINATED",
    // Registered eformsign tombstone codes (EM-CAT-03; shipped identifiers verbatim). BJJ-319 phase 5-3a.
    "EFORMSIGN_CREDENTIALS_SERVER_ONLY",
    "EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY",
    // Registered headless dispatch codes (EM-CAT-03; reason-token counterparts). BJJ-319 phase 5-4a.
    "INVALID_CUSTOMER_PHONE",
    "INVALID_PROVIDER_PHONE",
    "DOCUMENT_DISPATCH_IN_PROGRESS",
    "DOCUMENT_LOCK_UNAVAILABLE",
    "DOCUMENT_LOCK_LOST",
    "DUPLICATE_PENDING_DOCUMENT",
    "DISPATCH_ALREADY_ACCEPTED",
    "DISPATCH_UNCERTAIN",
    "REMOTE_DOCUMENT_UNCONFIRMED",
    "DOCUMENT_LOCAL_PERSIST_FAILED",
    "DOCUMENT_DISPATCH_FAILED",
    // Registered headless finalize codes (EM-CAT-03; reason-token counterparts). BJJ-319 phase 5-4b.
    "DOCUMENT_FINALIZE_IN_PROGRESS",
    "EFORMSIGN_TERMINAL_FAILURE",
    "DOCUMENT_FINALIZE_UNCONFIRMED",
    "DOCUMENT_FINALIZE_FAILED",
    // Registered completion end-date guard (review fix).
    "CONTRACT_END_DATE_BEFORE_START",
    // Registered account-state and reset-link codes (EM-CAT-03; shipped auth identifiers). BJJ-319 phase 6d2.
    "PENDING_APPROVAL",
    "ACCOUNT_REJECTED",
    "ACCOUNT_PROFILE_INCOMPLETE",
    "NO_ACCESSIBLE_BRANCH",
    "AUTH_RESET_TOKEN_INVALID",
    "AUTH_RESET_TOKEN_EXPIRED",
    "AUTH_RESET_TOKEN_USED",
    // Registered holiday-calendar codes (branch holiday overrides).
    "HOLIDAY_NAME_REQUIRED",
    "HOLIDAY_NOT_WEEKDAY",
    "HOLIDAY_DATE_IN_PAST",
    "HOLIDAY_YEAR_UNSUPPORTED",
    "HOLIDAY_ALREADY_PUBLIC",
    "HOLIDAY_NOT_PUBLIC",
    "HOLIDAY_OVERRIDE_EXISTS",
    "EMPLOYEE_ASSIGNMENT_UNAVAILABLE",
];

const PROBLEM_ERROR_CODES: readonly ProblemErrorCode[] = [
    "REQUIRED",
    "INVALID_FORMAT",
    "OUT_OF_RANGE",
    "INVALID_VALUE",
    "UNEXPECTED_FIELD",
];

const PROBLEM_OUTCOMES: readonly ProblemOutcome[] = [
    "NOT_APPLIED",
    "FAILED",
    "PARTIALLY_APPLIED",
    "UNKNOWN",
];

const PROBLEM_ERROR_LOCATIONS: readonly ProblemErrorLocation[] = [
    "body",
    "query",
    "path",
    "custom",
];

const FIELD_ERROR_DETAILS: Readonly<
    Record<ErrorLocale, Readonly<Record<ProblemErrorCode, string>>>
> = Object.freeze({
    "ko-KR": Object.freeze({
        REQUIRED: "필수 항목이에요.",
        INVALID_FORMAT: "입력 형식이 올바르지 않아요.",
        OUT_OF_RANGE: "허용 범위를 벗어난 값이에요.",
        INVALID_VALUE: "허용되지 않는 값이에요.",
        UNEXPECTED_FIELD: "허용되지 않는 항목이에요.",
    }),
    "en-US": Object.freeze({
        REQUIRED: "This field is required.",
        INVALID_FORMAT: "This field has an invalid format.",
        OUT_OF_RANGE: "This value is outside the allowed range.",
        INVALID_VALUE: "This value is not allowed.",
        UNEXPECTED_FIELD: "This field is not expected.",
    }),
});

const UNKNOWN_MESSAGES: Readonly<Record<ErrorLocale, string>> = Object.freeze({
    "ko-KR": "요청 처리 결과를 확인할 수 없어요.",
    "en-US": "We can’t confirm the result of this request.",
});

const READ_FAILURE_MESSAGES: Readonly<Record<ErrorLocale, string>> = Object.freeze({
    "ko-KR": "요청한 정보를 불러오지 못했어요.",
    "en-US": "We couldn’t load the requested information.",
});

const MUTATION_FAILURE_MESSAGES: Readonly<Record<ErrorLocale, string>> = Object.freeze({
    "ko-KR": "에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.",
    "en-US": "Something went wrong and the request wasn't completed. Please check and try again.",
});

const READ_CANCELED_MESSAGES: Readonly<Record<ErrorLocale, string>> = Object.freeze({
    "ko-KR": "조회 요청을 취소했어요.",
    "en-US": "The read request was canceled.",
});

const PROBLEM_DEFINITIONS: Readonly<
    Record<
        ProblemCode,
        {
            status: number;
            statuses?: readonly number[];
            title: Record<ErrorLocale, string>;
            detail: Record<ErrorLocale, string>;
        }
    >
> = {
    REQUEST_INVALID: {
        status: 400,
        title: {
            "ko-KR": "요청이 올바르지 않아요",
            "en-US": "Invalid request",
        },
        detail: {
            "ko-KR": "요청 형식이 올바르지 않아요.",
            "en-US": "The request format is invalid.",
        },
    },
    VALIDATION_FAILED: {
        status: 400,
        statuses: [400, 422],
        title: {
            "ko-KR": "입력값을 확인해 주세요",
            "en-US": "Validation failed",
        },
        detail: {
            "ko-KR": "입력 내용을 확인해 주세요.",
            "en-US": "Check the input values.",
        },
    },
    AUTH_REQUIRED: {
        status: 401,
        title: {
            "ko-KR": "로그인이 필요해요",
            "en-US": "Authentication required",
        },
        detail: {
            "ko-KR": "로그인한 뒤 다시 요청해 주세요.",
            "en-US": "Sign in before sending the request.",
        },
    },
    ACCESS_DENIED: {
        status: 403,
        title: {
            "ko-KR": "접근 권한이 없어요",
            "en-US": "Access denied",
        },
        detail: {
            "ko-KR": "이 작업을 할 권한이 없어요.",
            "en-US": "You don’t have permission to perform this operation.",
        },
    },
    RECEIPT_TEMPLATE_UNAVAILABLE: {
        status: 403,
        title: {
            "ko-KR": "영수증 양식을 사용할 수 없어요",
            "en-US": "Receipt template unavailable",
        },
        detail: {
            "ko-KR": "이 지점의 영수증 양식을 사용할 수 없어요. 관리자에게 양식 등록을 요청해 주세요.",
            "en-US": "This branch's receipt template is unavailable. Ask an administrator to register it.",
        },
    },
    MESSAGE_SENDER_NOT_APPROVED: {
        status: 403,
        title: {
            "ko-KR": "문자 발신번호 승인이 필요해요",
            "en-US": "Message sender not approved",
        },
        detail: {
            "ko-KR": "문자 발신번호 승인이 끝나지 않아 보낼 수 없어요. 설정에서 승인 상태를 확인해 주세요.",
            "en-US": "The SMS sender number is not approved yet. Check the approval status in settings.",
        },
    },
    RESOURCE_NOT_FOUND: {
        status: 404,
        title: {
            "ko-KR": "요청한 항목을 찾을 수 없어요",
            "en-US": "Resource not found",
        },
        detail: {
            "ko-KR": "요청한 정보를 찾을 수 없어요.",
            "en-US": "The requested resource could not be found.",
        },
    },
    REQUEST_CONFLICT: {
        status: 409,
        title: {
            "ko-KR": "요청을 완료할 수 없어요",
            "en-US": "Request conflict",
        },
        detail: {
            "ko-KR": "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.",
            "en-US": "This request conflicts with the current data state.",
        },
    },
    METHOD_NOT_ALLOWED: {
        status: 405,
        title: {
            "ko-KR": "지원하지 않는 요청 방식이에요",
            "en-US": "Method not allowed",
        },
        detail: {
            "ko-KR": "요청 방식을 확인해 주세요.",
            "en-US": "Check the method used for this request.",
        },
    },
    REQUEST_EXPIRED: {
        status: 410,
        title: {
            "ko-KR": "요청이 만료됐어요",
            "en-US": "Request expired",
        },
        detail: {
            "ko-KR": "요청한 정보의 이용 기간이 끝났어요.",
            "en-US": "The requested information is no longer available.",
        },
    },
    PAYLOAD_TOO_LARGE: {
        status: 413,
        title: {
            "ko-KR": "요청 데이터가 너무 커요",
            "en-US": "Payload too large",
        },
        detail: {
            "ko-KR": "데이터 크기를 줄인 뒤 다시 보내 주세요.",
            "en-US": "Reduce the payload size and send it again.",
        },
    },
    MEDIA_TYPE_UNSUPPORTED: {
        status: 415,
        title: {
            "ko-KR": "지원하지 않는 형식이에요",
            "en-US": "Media type unsupported",
        },
        detail: {
            "ko-KR": "지원되는 형식으로 다시 보내 주세요.",
            "en-US": "Send the request using a supported media type.",
        },
    },
    REQUEST_RATE_LIMITED: {
        status: 429,
        title: {
            "ko-KR": "요청이 너무 많아요",
            "en-US": "Too many requests",
        },
        detail: {
            "ko-KR": "잠시 기다린 뒤 요청 상태를 확인해 주세요.",
            "en-US": "Wait briefly and check the request status before continuing.",
        },
    },
    INTERNAL_ERROR: {
        status: 500,
        title: {
            "ko-KR": "서버 오류가 발생했어요",
            "en-US": "Internal server error",
        },
        detail: {
            "ko-KR": "요청을 처리하는 중 예상하지 못한 문제가 발생했어요.",
            "en-US": "Something unexpected happened while processing your request.",
        },
    },
    DEPENDENCY_UNAVAILABLE: {
        status: 503,
        title: {
            "ko-KR": "연결된 서비스를 이용할 수 없어요",
            "en-US": "Dependency unavailable",
        },
        detail: {
            "ko-KR": "연결된 서비스를 현재 이용할 수 없어요.",
            "en-US": "The connected service is currently unavailable.",
        },
    },
    UPSTREAM_INVALID_RESPONSE: {
        status: 502,
        title: {
            "ko-KR": "연결된 서비스 응답을 확인할 수 없어요",
            "en-US": "Invalid upstream response",
        },
        detail: {
            "ko-KR": "연결된 서비스의 응답이 올바르지 않아 결과를 확인할 수 없어요.",
            "en-US": "The connected service returned an invalid response, so the result cannot be confirmed.",
        },
    },
    UPSTREAM_TIMEOUT: {
        status: 504,
        title: {
            "ko-KR": "연결된 서비스 응답이 늦어요",
            "en-US": "Upstream timeout",
        },
        detail: {
            "ko-KR": "연결된 서비스의 응답을 기다리는 시간이 초과됐어요.",
            "en-US": "The connected service did not respond within the time limit.",
        },
    },
    CONTRACT_ALREADY_SIGNED: {
        status: 409,
        title: {
            "ko-KR": "이미 서명된 계약이에요",
            "en-US": "Contract already signed",
        },
        detail: {
            "ko-KR": "이미 서명된 계약은 다시 변경할 수 없어요.",
            "en-US": "A signed contract cannot be changed again.",
        },
    },
    MESSAGE_SEND_NOT_STARTED: {
        status: 503,
        title: {
            "ko-KR": "문자 발송을 시작하지 못했어요",
            "en-US": "Message sending did not start",
        },
        detail: {
            "ko-KR": "발송 기록을 만들지 못해 문자 발송을 시작하지 않았어요.",
            "en-US": "The message could not be sent because its delivery record was not created.",
        },
    },
    MESSAGE_SEND_UNCONFIRMED: {
        status: 502,
        statuses: [502, 503],
        title: {
            "ko-KR": "문자 발송 결과를 확인할 수 없어요",
            "en-US": "Message sending is unconfirmed",
        },
        detail: {
            "ko-KR": "문자 발송 결과를 확인할 수 없어 발송 기록을 먼저 확인해 주세요.",
            "en-US": "We can’t confirm the message result, so check the delivery record before trying again.",
        },
    },
    MESSAGE_SEND_PARTIAL: {
        status: 502,
        title: {
            "ko-KR": "문자 일부만 발송됐어요",
            "en-US": "Message sent partially",
        },
        detail: {
            "ko-KR": "일부 문자만 접수되어 전체 재발송 전에 발송 내역을 확인해 주세요.",
            "en-US": "Only some messages were accepted, so check the delivery history before sending again.",
        },
    },
    MESSAGE_SEND_REJECTED: {
        status: 502,
        title: {
            "ko-KR": "문자 발송이 거부됐어요",
            "en-US": "Message sending was rejected",
        },
        detail: {
            "ko-KR": "문자 공급자가 문자 발송 요청을 거부했어요.",
            "en-US": "The message provider rejected the send request.",
        },
    },
    MESSAGE_SEND_ALREADY_REQUESTED: {
        status: 409,
        title: {
            "ko-KR": "같은 문자 발송 요청이 있어요",
            "en-US": "Message request already exists",
        },
        detail: {
            "ko-KR": "같은 문자 발송 요청이 이미 있어 발송 기록을 확인해 주세요.",
            "en-US": "A matching message request already exists, so check its delivery status.",
        },
    },
    MESSAGE_DEFAULT_RULE_DELETE_BLOCKED: {
        status: 409,
        title: {
            "ko-KR": "기본 문자 규칙은 삭제할 수 없어요",
            "en-US": "Default message rules cannot be deleted",
        },
        detail: {
            "ko-KR": "기본 문자 규칙은 삭제할 수 없어요. 대신 비활성화해 주세요.",
            "en-US": "Default message rules cannot be deleted. Deactivate the rule instead.",
        },
    },
    MESSAGE_REQUEST_KEY_CONFLICT: {
        status: 409,
        title: {
            "ko-KR": "문자 요청 식별자가 충돌했어요",
            "en-US": "Message request key conflict",
        },
        detail: {
            "ko-KR": "같은 요청 식별자가 다른 발송 내용에 사용됐어요.",
            "en-US": "The request key was already used with different message content.",
        },
    },
    MESSAGE_RESEND_DELIVERY_UNCONFIRMED: {
        status: 409,
        title: {
            "ko-KR": "이전 문자 전달 여부를 확인할 수 없어요",
            "en-US": "Previous message delivery is unconfirmed",
        },
        detail: {
            "ko-KR": "이전 번호로 전달됐는지 확인되지 않아 새 번호로 재발송하지 않았어요. 필요하면 새 문자를 보내 주세요.",
            "en-US": "We couldn’t confirm delivery to the previous number, so we didn’t resend to the new number. Send a new message if needed.",
        },
    },
    // Registered client/employee codes (EM-CAT-01 satisfied; spec examples are illustrative). BJJ-319 reconciliation 2026-09-14.
    CLIENT_SERVICE_PERIOD_INVALID: {
        status: 400,
        title: {
            "ko-KR": "서비스 기간을 확인해 주세요",
            "en-US": "Check the service period",
        },
        detail: {
            "ko-KR": "서비스 시작일은 종료일보다 늦을 수 없어요.",
            "en-US": "The service start date cannot be later than the end date.",
        },
    },
    CLIENT_SERVICE_PERIOD_UNCOMPUTABLE: {
        status: 400,
        title: {
            "ko-KR": "서비스 기간을 계산할 수 없어요",
            "en-US": "Service period could not be calculated",
        },
        detail: {
            "ko-KR": "서비스 기간을 계산할 수 없어요. 시작일과 종료일을 확인해 주세요.",
            "en-US": "The service period could not be calculated. Check the start and end dates.",
        },
    },
    CLIENT_DURATION_OUT_OF_RANGE: {
        status: 400,
        title: {
            "ko-KR": "서비스 기간(횟수)을 확인해 주세요",
            "en-US": "Check the session count",
        },
        detail: {
            "ko-KR": "서비스 횟수가 시작일과 종료일 사이의 영업일 수를 벗어났어요.",
            "en-US": "The session count is outside the business days between the start and end dates.",
        },
    },
    CLIENT_DURATION_NEEDS_SERVICE_PERIOD: {
        status: 400,
        title: {
            "ko-KR": "시작일과 종료일이 필요해요",
            "en-US": "Start and end dates are required",
        },
        detail: {
            "ko-KR": "서비스 기간을 지정하려면 시작일과 종료일이 모두 필요해요.",
            "en-US": "Both the start and end dates are required to set the service period.",
        },
    },
    CLIENT_SERVICE_STATUS_INVALID: {
        status: 400,
        title: {
            "ko-KR": "계약 상태를 확인해 주세요",
            "en-US": "Check the service status",
        },
        detail: {
            "ko-KR": "허용되지 않는 계약 상태예요.",
            "en-US": "The service status is not allowed.",
        },
    },
    CLIENT_AREA_UNAVAILABLE: {
        status: 400,
        title: {
            "ko-KR": "관할 지역을 사용할 수 없어요",
            "en-US": "Area unavailable",
        },
        detail: {
            "ko-KR": "선택한 관할 지역을 사용할 수 없어요.",
            "en-US": "The selected area is not available.",
        },
    },
    CLIENT_RETENTION_BLOCKED: {
        status: 409,
        title: {
            "ko-KR": "고객을 삭제할 수 없어요",
            "en-US": "Cannot delete the customer",
        },
        detail: {
            "ko-KR": "연결된 운영 또는 이력 데이터가 있어 고객을 삭제할 수 없어요.",
            "en-US": "This customer has linked operational or history data and cannot be deleted.",
        },
    },
    CLIENT_SESSION_CUT_FIELDS_LOCKED: {
        status: 409,
        title: {
            "ko-KR": "조정된 서비스 일수와 금액을 바꿀 수 없어요",
            "en-US": "Adjusted service days and amounts are locked",
        },
        detail: {
            "ko-KR": "회차 조정으로 바뀐 서비스 일수·금액은 바꿀 수 없어요.",
            "en-US": "You cannot change service days or amounts adjusted by a session cut.",
        },
    },
    CLIENT_PHONE_ALREADY_REGISTERED: {
        status: 409,
        title: {
            "ko-KR": "이미 등록된 연락처예요",
            "en-US": "Phone number already registered",
        },
        detail: {
            "ko-KR": "같은 전화번호의 고객이 이미 등록되어 있어요.",
            "en-US": "A customer with the same phone number is already registered.",
        },
    },
    EMPLOYEE_PHONE_ALREADY_REGISTERED: {
        status: 409,
        title: {
            "ko-KR": "이미 등록된 연락처예요",
            "en-US": "Phone number already registered",
        },
        detail: {
            "ko-KR": "같은 전화번호의 관리사가 이미 등록되어 있어요.",
            "en-US": "An employee with the same phone number is already registered.",
        },
    },
    EMPLOYEE_PHONE_HELD_BY_DELETED: {
        status: 409,
        title: {
            "ko-KR": "예전에 삭제된 기록이 있어요",
            "en-US": "Phone number held by a deleted employee",
        },
        detail: {
            "ko-KR": "이전에 삭제된 제공인력이 이 전화번호를 사용했어요. 복원하거나 새 관리사로 등록할 수 있어요.",
            "en-US": "A previously deleted provider used this phone number. You can restore them or register a new caregiver.",
        },
    },
    EMPLOYEE_ASSIGNMENT_UNAVAILABLE: {
        status: 400,
        title: {
            "ko-KR": "다음 서비스 배정이 비활성화되어 있어요",
            "en-US": "Employee is unavailable for new assignments",
        },
        detail: {
            "ko-KR": "선택한 제공인력의 다음 서비스 배정이 비활성화되어 있어요. 제공인력 정보에서 다음 서비스 배정을 활성화하거나 다른 제공인력을 선택해 주세요.",
            "en-US": "The selected employee is unavailable for new assignments. Enable next-service assignment in their profile or select another employee.",
        },
    },
    EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED: {
        status: 409,
        title: {
            "ko-KR": "진행 중인 배정이 있어요",
            "en-US": "Active assignments exist",
        },
        detail: {
            "ko-KR": "진행 중인 배정이 있는 관리사는 삭제할 수 없어요. 배정 종료 또는 교체 후 다시 시도해 주세요.",
            "en-US": "This employee has active assignments and cannot be deleted. End or replace the assignments and try again.",
        },
    },
    EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE: {
        status: 400,
        title: {
            "ko-KR": "배정할 수 없는 제공인력이에요",
            "en-US": "This employee cannot be assigned",
        },
        detail: {
            "ko-KR": "선택한 제공인력이 해당 지점 소속이 아니거나 배정 가능한 상태가 아니에요.",
            "en-US": "The selected employee does not belong to the branch or is not available for assignment.",
        },
    },
    SERVICE_RECORD_WRITE_TARGET_CHANGED: {
        status: 409,
        title: {
            "ko-KR": "작업 대상이 변경됐어요",
            "en-US": "The write target changed",
        },
        detail: {
            "ko-KR": "작업 도중 대상 정보가 바뀌어 요청을 적용하지 않았어요. 최신 상태를 확인한 뒤 다시 시도해 주세요.",
            "en-US": "The target changed while the request was in progress, so it was not applied. Check the latest state and try again.",
        },
    },
    EMPLOYEE_SCHEDULE_OVERLAP: {
        status: 409,
        title: {
            "ko-KR": "일정이 겹쳐요",
            "en-US": "Schedule dates overlap",
        },
        detail: {
            "ko-KR": "같은 고객의 활성 일정과 기간이 겹쳐요.",
            "en-US": "An active schedule for this client overlaps the requested dates.",
        },
    },
    SCHEDULE_RETENTION_BLOCKED: {
        status: 409,
        title: {
            "ko-KR": "일정을 삭제할 수 없어요",
            "en-US": "Cannot delete the schedule",
        },
        detail: {
            "ko-KR": "일정이 시작했거나 연결된 운영 또는 이력 데이터가 있어 삭제할 수 없어요.",
            "en-US": "This schedule has started or has linked operational or history data and cannot be deleted.",
        },
    },
    // Registered schedule-change codes (EM-CAT-03). BJJ-319 phase 4c-2.
    SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE: {
        status: 409,
        title: {
            "ko-KR": "저장된 예정 회차를 확인할 수 없어요",
            "en-US": "Planned session dates are unavailable",
        },
        detail: {
            "ko-KR": "저장된 예정 회차 정보를 확인할 수 없어 일정을 변경할 수 없어요.",
            "en-US": "The stored planned session dates could not be read, so the schedule cannot be changed.",
        },
    },
    INVALID_SCHEDULE_DATE: {
        status: 400,
        title: {
            "ko-KR": "선택한 날짜로 변경할 수 없어요",
            "en-US": "The selected date cannot be used",
        },
        detail: {
            "ko-KR": "선택한 날짜로는 회차 일정을 변경할 수 없어요.",
            "en-US": "The session schedule cannot be changed to the selected date.",
        },
    },
    ALL_SESSIONS_SUBMITTED: {
        status: 409,
        title: {
            "ko-KR": "모든 회차가 제출됐어요",
            "en-US": "All sessions were submitted",
        },
        detail: {
            "ko-KR": "모든 회차가 이미 제출되어 일정을 변경할 수 없어요.",
            "en-US": "Every session has already been submitted, so the schedule cannot be changed.",
        },
    },
    REQUEST_NOT_PENDING: {
        status: 409,
        title: {
            "ko-KR": "이미 처리된 요청이에요",
            "en-US": "The request was already decided",
        },
        detail: {
            "ko-KR": "이미 처리됐거나 취소된 요청이라 다시 처리할 수 없어요.",
            "en-US": "This request was already approved or canceled, so it cannot be processed again.",
        },
    },
    REQUEST_STALE: {
        status: 409,
        title: {
            "ko-KR": "요청을 적용할 수 없어요",
            "en-US": "The request can no longer be applied",
        },
        detail: {
            "ko-KR": "요청 이후 일정이 바뀌어 적용할 수 없어요. 최신 상태를 확인해 주세요.",
            "en-US": "The schedule changed after the request was created, so it cannot be applied. Check the latest state.",
        },
    },
    SERVICE_RECORD_IN_HOUSE: {
        status: 410,
        title: {
            "ko-KR": "제공기록지는 자체 시스템에서 처리해요",
            "en-US": "Service records are handled in-house",
        },
        detail: {
            "ko-KR": "이 건의 제공기록지는 이폼사인에서 만들 수 없어요.",
            "en-US": "An eformsign document cannot be created for this service record.",
        },
    },
    // Registered service-record period-lock codes (thrown by validatePeriodChange; shipped identifiers verbatim).
    SERVICE_RECORD_FINALIZED: {
        status: 409,
        title: {
            "ko-KR": "서비스 기록이 확정됐어요",
            "en-US": "The service record is finalized",
        },
        detail: {
            "ko-KR": "서비스 기록이 이미 확정되어 시작일·종료일·서비스 기간을 바꿀 수 없어요. 저장된 기간 그대로 진행해 주세요.",
            "en-US": "The service record is already finalized, so the start date, end date, and number of sessions cannot be changed. Continue with the saved period.",
        },
    },
    SERVICE_RECORD_START_DATE_LOCKED: {
        status: 409,
        title: {
            "ko-KR": "시작일을 바꿀 수 없어요",
            "en-US": "The start date cannot be changed",
        },
        detail: {
            "ko-KR": "서비스가 이미 시작됐거나 회차 기록이 있어 시작일을 바꿀 수 없어요. 저장된 시작일 그대로 진행해 주세요.",
            "en-US": "Service has already started or sessions exist, so the start date cannot be changed. Continue with the saved start date.",
        },
    },
    SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION: {
        status: 409,
        title: {
            "ko-KR": "제출된 회차의 날짜보다 이전으로 수정할 수 없어요",
            "en-US": "The end date cannot be before a submitted session",
        },
        detail: {
            "ko-KR": "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
            "en-US": "The end date must be on or after the date of the last submitted session.",
        },
    },
    CLIENT_END_DATE_CHANGE_STALE: {
        status: 409,
        title: {
            "ko-KR": "변경 내용을 다시 확인해 주세요",
            "en-US": "Review the change again",
        },
        detail: {
            "ko-KR": "그동안 제공기록지가 바뀌었어요. 변경 내용을 다시 확인해 주세요.",
            "en-US": "The service record changed in the meantime. Review the change again.",
        },
    },
    CLIENT_END_DATE_CHANGE_DECISION_REQUIRED: {
        status: 409,
        title: {
            "ko-KR": "종료일 변경을 확인해 주세요",
            "en-US": "Confirm the end date change",
        },
        detail: {
            "ko-KR": "종료일을 바꾸면 서비스 기간이나 회차가 함께 바뀌어요. 고객 수정에서 변경 내용을 확인한 뒤 저장해 주세요.",
            "en-US": "Changing the end date also changes the service period or the sessions. Review the change in the client edit form before saving.",
        },
    },
    CLIENT_END_DATE_NOT_SERVICE_DAY: {
        status: 409,
        title: {
            "ko-KR": "종료일은 서비스하는 날로 선택해 주세요",
            "en-US": "Choose a service day as the end date",
        },
        detail: {
            "ko-KR": "고객의 서비스 요일이 아닌 날은 종료일로 정할 수 없어요.",
            "en-US": "The end date must be a day on which the client receives service.",
        },
    },
    CLIENT_END_DATE_SESSION_COUNT_MISMATCH: {
        status: 409,
        title: {
            "ko-KR": "종료일을 바꿀 수 없어요",
            "en-US": "The end date cannot be changed",
        },
        detail: {
            "ko-KR": "기록지마다 회차 수가 달라 종료일을 바꿀 수 없어요. 기록지 수정에서 날짜를 바꿔 주세요.",
            "en-US": "The records have different session counts. Change the dates in the record editor.",
        },
    },
    SERVICE_RECORD_END_DATE_REQUIRED: {
        status: 409,
        title: {
            "ko-KR": "종료일이 필요해요",
            "en-US": "An end date is required",
        },
        detail: {
            "ko-KR": "회차 기록이 있어 종료일을 비울 수 없어요. 종료일을 입력한 뒤 다시 시도해 주세요.",
            "en-US": "Sessions exist, so the end date cannot be cleared. Enter an end date and try again.",
        },
    },
    SERVICE_RECORD_DURATION_REQUIRED: {
        status: 409,
        title: {
            "ko-KR": "서비스 기간이 필요해요",
            "en-US": "A service period is required",
        },
        detail: {
            "ko-KR": "회차 기록이 있어 서비스 기간을 비울 수 없어요. 서비스 기간을 입력한 뒤 다시 시도해 주세요.",
            "en-US": "Sessions exist, so the service period cannot be cleared. Enter a service period and try again.",
        },
    },
    SERVICE_RECORD_DURATION_CANNOT_DECREASE: {
        status: 409,
        title: {
            "ko-KR": "서비스 기간을 줄일 수 없어요",
            "en-US": "The service period cannot be reduced",
        },
        detail: {
            "ko-KR": "이미 기록된 회차보다 서비스 기간을 줄일 수 없어요. 기록된 회차 이상으로 정해 주세요.",
            "en-US": "The service period cannot be reduced below the sessions already recorded. Choose a period at least as long as the recorded sessions.",
        },
    },
    // Registered contract-send guard codes (EM-CAT-03). BJJ-319 phase 5-1.
    CLIENT_ASSIGNMENT_REQUIRED: {
        status: 409,
        title: {
            "ko-KR": "고객 배정이 필요해요",
            "en-US": "Client assignment required",
        },
        detail: {
            "ko-KR": "고객의 제공인력 배정을 먼저 저장해 주세요.",
            "en-US": "Save the client's provider assignment first.",
        },
    },
    DOCUMENT_PROVIDER_MISMATCH: {
        status: 409,
        title: {
            "ko-KR": "제공인력 정보가 일치하지 않아요",
            "en-US": "Provider information does not match",
        },
        detail: {
            "ko-KR": "전자문서의 제공인력과 고객 배정 정보가 일치하지 않아요.",
            "en-US": "The document provider does not match the client's saved assignment.",
        },
    },
    CLIENT_SERVICE_TERMINATED: {
        status: 409,
        title: {
            "ko-KR": "해지된 고객이에요",
            "en-US": "This client's service has ended",
        },
        detail: {
            "ko-KR": "해지된 고객에게는 전자문서를 발송할 수 없어요.",
            "en-US": "Documents cannot be sent to a client whose service has ended.",
        },
    },
    // Registered eformsign tombstone codes (EM-CAT-03; shipped identifiers verbatim). BJJ-319 phase 5-3a.
    EFORMSIGN_CREDENTIALS_SERVER_ONLY: {
        status: 410,
        title: {
            "ko-KR": "서버 전용 기능이에요",
            "en-US": "Server-only feature",
        },
        detail: {
            "ko-KR": "전자서명 자격증명은 서버에서만 사용할 수 있어요.",
            "en-US": "eformsign credentials can only be used on the server.",
        },
    },
    EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY: {
        status: 410,
        title: {
            "ko-KR": "서버 전용 작업이에요",
            "en-US": "Server-only operation",
        },
        detail: {
            "ko-KR": "이 전자서명 작업은 서버에서만 실행할 수 있어요. 자동 발송 절차를 이용해 주세요.",
            "en-US": "This eformsign operation can only run on the server. Use the automated dispatch flow instead.",
        },
    },
    // Registered headless dispatch codes (EM-CAT-03; reason-token counterparts). BJJ-319 phase 5-4a.
    // ko copy reuses the sentences the web/mobile dispatch UIs already show for the
    // matching reason tokens where one exists; the rest are authored (해요체).
    INVALID_CUSTOMER_PHONE: {
        status: 400,
        title: {
            "ko-KR": "계약서 연락처를 확인해 주세요",
            "en-US": "Check the contract contact",
        },
        detail: {
            "ko-KR": "계약서에 입력한 고객 연락처가 올바르지 않아요.",
            "en-US": "The customer contact entered on the contract is invalid.",
        },
    },
    INVALID_PROVIDER_PHONE: {
        status: 400,
        title: {
            "ko-KR": "제공인력 연락처를 확인해 주세요",
            "en-US": "Check the provider contact",
        },
        detail: {
            "ko-KR": "계약서에 입력한 제공인력 연락처가 올바르지 않아요.",
            "en-US": "The provider contact entered on the contract is invalid.",
        },
    },
    DOCUMENT_DISPATCH_IN_PROGRESS: {
        status: 409,
        title: {
            "ko-KR": "이 문서를 처리하는 중이에요",
            "en-US": "This document is already being processed",
        },
        detail: {
            "ko-KR": "이 문서를 처리하는 중이에요. 잠시 후 다시 시도해 주세요.",
            "en-US": "This document is already being processed. Try again shortly.",
        },
    },
    DOCUMENT_LOCK_UNAVAILABLE: {
        status: 503,
        title: {
            "ko-KR": "처리 순서를 확보하지 못했어요",
            "en-US": "Could not secure the processing slot",
        },
        detail: {
            "ko-KR": "처리 순서를 확보하지 못했어요. 잠시 후 다시 시도해 주세요.",
            "en-US": "The processing slot could not be secured. Try again shortly.",
        },
    },
    DOCUMENT_LOCK_LOST: {
        status: 409,
        title: {
            "ko-KR": "처리 순서를 유지하지 못했어요",
            "en-US": "The processing slot was lost",
        },
        detail: {
            "ko-KR": "처리 순서를 확보하지 못했어요. 잠시 후 다시 시도해 주세요.",
            "en-US": "The processing slot could not be secured. Try again shortly.",
        },
    },
    DUPLICATE_PENDING_DOCUMENT: {
        status: 409,
        title: {
            "ko-KR": "최근 생성된 진행 중 문서가 있어요",
            "en-US": "A recent pending document exists",
        },
        detail: {
            "ko-KR": "최근 생성된 진행 중 문서가 있어 계약 목록에서 상태를 확인해 주세요.",
            "en-US": "A recently created pending document exists, so check its status in the contract list.",
        },
    },
    DISPATCH_ALREADY_ACCEPTED: {
        status: 409,
        title: {
            "ko-KR": "이미 처리를 접수했어요",
            "en-US": "The request was already accepted",
        },
        detail: {
            "ko-KR": "이 단계는 이미 처리를 접수했어요. 문서 상태가 갱신되면 다음 단계를 진행할 수 있어요.",
            "en-US": "This step already accepted the request, so the next step can continue once the document status updates.",
        },
    },
    DISPATCH_UNCERTAIN: {
        status: 502,
        title: {
            "ko-KR": "직전 요청의 처리 결과를 확인하지 못했어요",
            "en-US": "The previous request result is unconfirmed",
        },
        detail: {
            "ko-KR": "직전 요청의 처리 결과를 확인하지 못했어요. eformsign에서 문서 상태를 확인한 뒤 다시 시도해 주세요.",
            "en-US": "We can’t confirm the result of the previous request. Check the document status in eformsign before trying again.",
        },
    },
    REMOTE_DOCUMENT_UNCONFIRMED: {
        status: 502,
        title: {
            "ko-KR": "문서 생성 상태를 확인할 수 없어요",
            "en-US": "The document creation result is unconfirmed",
        },
        detail: {
            "ko-KR": "문서 생성 상태를 확인할 수 없어요. 전자문서 목록에서 확인 후 다시 시도해 주세요.",
            "en-US": "We can’t confirm whether the document was created. Check the e-form document list before trying again.",
        },
    },
    DOCUMENT_LOCAL_PERSIST_FAILED: {
        status: 502,
        title: {
            "ko-KR": "생성된 문서 등록에 실패했어요",
            "en-US": "The created document could not be registered",
        },
        detail: {
            "ko-KR": "문서는 생성되었으나 등록에 실패했어요. 잠시 후 다시 시도해 주세요.",
            "en-US": "The document was created but could not be registered. Try again shortly.",
        },
    },
    DOCUMENT_DISPATCH_FAILED: {
        status: 502,
        title: {
            "ko-KR": "전자문서 발송에 실패했어요",
            "en-US": "Document dispatch failed",
        },
        detail: {
            "ko-KR": "백엔드 자동 처리에 실패했어요. 재시도하거나 수동 입력을 사용해 주세요.",
            "en-US": "The automated backend processing failed. Retry or use manual entry.",
        },
    },
    // Registered headless finalize codes (EM-CAT-03; reason-token counterparts). BJJ-319 phase 5-4b.
    // ko copy reuses the sentences the web finalize UI already shows for the
    // matching reason tokens where one exists; the rest are authored (해요체).
    DOCUMENT_FINALIZE_IN_PROGRESS: {
        status: 409,
        title: {
            "ko-KR": "이 문서를 처리하는 중이에요",
            "en-US": "This document is already being processed",
        },
        detail: {
            "ko-KR": "이 문서를 처리하는 중이에요. 잠시 후 다시 시도해 주세요.",
            "en-US": "This document is already being processed. Try again shortly.",
        },
    },
    EFORMSIGN_TERMINAL_FAILURE: {
        status: 502,
        title: {
            "ko-KR": "문서가 종료 상태로 처리됐어요",
            "en-US": "The document ended in a terminal state",
        },
        detail: {
            "ko-KR": "eformsign에서 문서가 종료 상태로 처리됐어요. 문서 상태를 확인해 주세요.",
            "en-US": "eformsign moved the document into a terminal state. Check the document status.",
        },
    },
    DOCUMENT_FINALIZE_UNCONFIRMED: {
        status: 502,
        title: {
            "ko-KR": "완료 처리 결과를 확인할 수 없어요",
            "en-US": "The finalize result is unconfirmed",
        },
        detail: {
            "ko-KR": "완료 처리 결과를 확인하지 못했어요. eformsign에서 문서 상태를 확인한 뒤 다시 시도해 주세요.",
            "en-US": "We can’t confirm the finalize result. Check the document status in eformsign before trying again.",
        },
    },
    DOCUMENT_FINALIZE_FAILED: {
        status: 502,
        title: {
            "ko-KR": "전자문서 완료 처리에 실패했어요",
            "en-US": "Document finalize failed",
        },
        detail: {
            "ko-KR": "백엔드 자동 완료 처리에 실패했어요. 재시도하거나 화면에서 직접 완료 처리해 주세요.",
            "en-US": "The automated backend finalize failed. Retry or finish the step manually.",
        },
    },
    CONTRACT_END_DATE_BEFORE_START: {
        status: 409,
        title: {
            "ko-KR": "종료일이 계약 시작일보다 빨라요",
            "en-US": "The end date is before the contract start date",
        },
        detail: {
            "ko-KR": "종료일이 계약서에 적힌 시작일보다 빨라서 완료 처리하지 않았어요. 계약서는 바뀌지 않았어요. 종료일을 확인한 뒤 다시 시도해 주세요. 서비스 시작일 자체가 바뀌었다면, 검토 필요 상태에서는 PC 화면의 [문서 수정]으로 계약 시작일과 서비스 기간을 고치고 그 밖에는 계약서를 새로 작성해야 해요.",
            "en-US": "The end date is before the start date printed in the contract, so completion was not applied. The contract was not changed. Check the end date and try again. If the service start date itself changed, correct the contract start date and service period with Edit document on a desktop while the contract is awaiting review; otherwise the contract has to be written again.",
        },
    },
    PENDING_APPROVAL: {
        status: 403,
        title: {
            "ko-KR": "승인 대기 중이에요",
            "en-US": "Awaiting approval",
        },
        detail: {
            "ko-KR": "관리자 승인 대기 중이에요. 승인된 후에 로그인할 수 있어요.",
            "en-US": "Your account is awaiting admin approval. You can sign in once it is approved.",
        },
    },
    ACCOUNT_REJECTED: {
        status: 403,
        title: {
            "ko-KR": "가입이 거부되었어요",
            "en-US": "Sign-up rejected",
        },
        detail: {
            "ko-KR": "가입이 거부되었어요. 자세한 내용은 관리자에게 문의해 주세요.",
            "en-US": "This sign-up was rejected. Contact an administrator for details.",
        },
    },
    ACCOUNT_PROFILE_INCOMPLETE: {
        status: 403,
        title: {
            "ko-KR": "가입 정보가 누락되었어요",
            "en-US": "Sign-up details incomplete",
        },
        detail: {
            "ko-KR": "가입 정보가 누락되었어요. 오너에게 문의해 주세요.",
            "en-US": "Required sign-up details are missing. Contact an administrator.",
        },
    },
    NO_ACCESSIBLE_BRANCH: {
        status: 403,
        title: {
            "ko-KR": "접근 가능한 지점이 없어요",
            "en-US": "No accessible branch",
        },
        detail: {
            "ko-KR": "접근 가능한 지점이 없어요. 관리자에게 문의해 주세요.",
            "en-US": "There is no branch you can access. Contact an administrator.",
        },
    },
    AUTH_RESET_TOKEN_INVALID: {
        status: 400,
        title: {
            "ko-KR": "재설정 링크가 올바르지 않아요",
            "en-US": "Reset link is invalid",
        },
        detail: {
            "ko-KR": "이 재설정 링크는 유효하지 않아요. 새 재설정 이메일을 요청해 주세요.",
            "en-US": "This reset link is not valid. Request a new reset email.",
        },
    },
    AUTH_RESET_TOKEN_EXPIRED: {
        status: 400,
        title: {
            "ko-KR": "재설정 링크가 만료되었어요",
            "en-US": "Reset link expired",
        },
        detail: {
            "ko-KR": "재설정 링크가 만료되었어요. 새 재설정 이메일을 요청해 주세요.",
            "en-US": "This reset link has expired. Request a new reset email.",
        },
    },
    AUTH_RESET_TOKEN_USED: {
        status: 400,
        title: {
            "ko-KR": "이미 사용된 재설정 링크예요",
            "en-US": "Reset link already used",
        },
        detail: {
            "ko-KR": "이미 사용된 재설정 링크예요. 새 재설정 이메일을 요청해 주세요.",
            "en-US": "This reset link has already been used. Request a new reset email.",
        },
    },
    HOLIDAY_NAME_REQUIRED: {
        status: 400,
        title: {
            "ko-KR": "공휴일 이름을 입력해 주세요",
            "en-US": "A holiday name is required",
        },
        detail: {
            "ko-KR": "공휴일 이름을 입력해 주세요. 1자 이상 50자 이하로 적어 주세요.",
            "en-US": "Enter a holiday name between 1 and 50 characters.",
        },
    },
    HOLIDAY_NOT_WEEKDAY: {
        status: 400,
        title: {
            "ko-KR": "평일만 휴무일로 추가할 수 있어요",
            "en-US": "Only weekdays can be added as holidays",
        },
        detail: {
            "ko-KR": "토요일과 일요일은 이미 쉬는 날이라 휴무일로 추가할 수 없어요. 평일을 선택해 주세요.",
            "en-US": "Saturdays and Sundays are already non-business days. Choose a weekday.",
        },
    },
    HOLIDAY_DATE_IN_PAST: {
        status: 409,
        title: {
            "ko-KR": "지난 날짜는 바꿀 수 없어요",
            "en-US": "Past dates can’t be changed",
        },
        detail: {
            "ko-KR": "지난 날짜는 바꿀 수 없어요. 오늘 이후 날짜를 선택해 주세요.",
            "en-US": "Past dates can’t be changed. Choose today or a later date.",
        },
    },
    HOLIDAY_YEAR_UNSUPPORTED: {
        status: 409,
        title: {
            "ko-KR": "아직 지원하지 않는 연도예요",
            "en-US": "This year isn’t supported yet",
        },
        detail: {
            "ko-KR": "이 연도의 공휴일 정보가 아직 없어요. 공휴일 정보가 준비된 뒤에 다시 시도해 주세요.",
            "en-US": "Holiday data isn’t available for this year yet. Try again once it is published.",
        },
    },
    HOLIDAY_ALREADY_PUBLIC: {
        status: 409,
        title: {
            "ko-KR": "이미 공휴일이에요",
            "en-US": "This date is already a public holiday",
        },
        detail: {
            "ko-KR": "이 날짜는 이미 공휴일이에요. 다른 날짜를 선택해 주세요.",
            "en-US": "This date is already a public holiday. Choose another date.",
        },
    },
    HOLIDAY_NOT_PUBLIC: {
        status: 409,
        title: {
            "ko-KR": "공휴일이 아닌 날짜예요",
            "en-US": "This date is not a public holiday",
        },
        detail: {
            "ko-KR": "공휴일이 아닌 날짜는 제외할 수 없어요. 공휴일을 선택해 주세요.",
            "en-US": "Only public holidays can be excluded. Choose a public holiday.",
        },
    },
    HOLIDAY_OVERRIDE_EXISTS: {
        status: 409,
        title: {
            "ko-KR": "이미 설정된 날짜예요",
            "en-US": "This date already has a setting",
        },
        detail: {
            "ko-KR": "이 날짜에는 이미 지점 설정이 있어요. 기존 설정을 삭제한 뒤 다시 시도해 주세요.",
            "en-US": "This date already has a branch setting. Remove it and try again.",
        },
    },
};

function typeUriFor(code: ProblemCode): string {
    return `${PROBLEM_TYPE_BASE_URI}${code.toLowerCase().replaceAll("_", "-")}`;
}

function freezeCatalog(): Readonly<Record<ProblemCode, ProblemCatalogEntry>> {
    const entries = {} as Record<ProblemCode, ProblemCatalogEntry>;

    for (const code of PROBLEM_CODES) {
        const definition = PROBLEM_DEFINITIONS[code];
        const statuses = Object.freeze([...(definition.statuses ?? [definition.status])]);
        const title = Object.freeze({ ...definition.title });
        const detail = Object.freeze({ ...definition.detail });
        const fieldErrors = Object.freeze({
            "ko-KR": FIELD_ERROR_DETAILS["ko-KR"],
            "en-US": FIELD_ERROR_DETAILS["en-US"],
        });
        entries[code] = Object.freeze({
            code,
            type: typeUriFor(code),
            status: definition.status,
            statuses,
            allowedStatuses: statuses,
            title,
            detail,
            fieldErrors,
        });
    }

    return Object.freeze(entries);
}

export const PROBLEM_CATALOG = freezeCatalog();
/** Lower-case alias for consumers that prefer a value-style catalog name. */
export const problemCatalog = PROBLEM_CATALOG;
/** Generic alias kept for callers that import the contract's “catalog”. */
export const catalog = PROBLEM_CATALOG;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

function readOwn(value: Record<string, unknown>, key: string): { present: boolean; value?: unknown } {
    if (!hasOwn(value, key)) {
        return { present: false };
    }

    try {
        return { present: true, value: value[key] };
    } catch {
        return { present: true, value: undefined };
    }
}

function isProblemCode(value: unknown): value is ProblemCode {
    return typeof value === "string" && (PROBLEM_CODES as readonly string[]).includes(value);
}

function isProblemErrorCode(value: unknown): value is ProblemErrorCode {
    return typeof value === "string" && (PROBLEM_ERROR_CODES as readonly string[]).includes(value);
}

function isProblemOutcome(value: unknown): value is ProblemOutcome {
    return typeof value === "string" && (PROBLEM_OUTCOMES as readonly string[]).includes(value);
}

function isProblemErrorLocation(value: unknown): value is ProblemErrorLocation {
    return typeof value === "string" && (PROBLEM_ERROR_LOCATIONS as readonly string[]).includes(value);
}

function isErrorLocale(value: unknown): value is ErrorLocale {
    return value === "ko-KR" || value === "en-US";
}

function localeOrDefault(value: unknown): ErrorLocale {
    return isErrorLocale(value) ? value : DEFAULT_LOCALE;
}

function isSafeIdentifier(value: unknown): value is string {
    return typeof value === "string"
        && value.length > 0
        && value.length <= MAX_IDENTIFIER_LENGTH
        && !CONTROL_CHARACTER_PATTERN.test(value)
        && SAFE_IDENTIFIER_PATTERN.test(value);
}

function isSafeText(value: unknown): value is string {
    return typeof value === "string"
        && value.length > 0
        && !CONTROL_CHARACTER_PATTERN.test(value);
}

function isValidPointer(value: unknown): value is string {
    return typeof value === "string"
        && value.length <= MAX_POINTER_LENGTH
        && !CONTROL_CHARACTER_PATTERN.test(value)
        && RFC6901_POINTER_PATTERN.test(value);
}

function hasOnlyEmptyParams(value: unknown): boolean {
    if (value === undefined) {
        return true;
    }
    if (!isRecord(value)) {
        return false;
    }
    try {
        return Reflect.ownKeys(value).length === 0;
    } catch {
        return false;
    }
}

function statusIsAllowed(code: ProblemCode, status: unknown): status is number {
    return typeof status === "number"
        && Number.isInteger(status)
        && PROBLEM_CATALOG[code].allowedStatuses.includes(status);
}

function cloneParams(): Record<string, never> {
    return {};
}

function sanitizedFieldError(
    value: unknown,
    locale: ErrorLocale,
): ProblemError | null {
    if (!isRecord(value)) {
        return null;
    }

    const pointer = readOwn(value, "pointer");
    const code = readOwn(value, "code");
    const detail = readOwn(value, "detail");
    const location = readOwn(value, "location");

    if (!pointer.present || !isValidPointer(pointer.value)
        || !code.present || !isProblemErrorCode(code.value)
        || !detail.present || !isSafeText(detail.value)) {
        return null;
    }
    if (location.present && !isProblemErrorLocation(location.value)) {
        return null;
    }

    const sanitized: ProblemError = {
        pointer: pointer.value,
        code: code.value,
        detail: FIELD_ERROR_DETAILS[locale][code.value],
    };
    if (location.present) {
        sanitized.location = location.value as ProblemErrorLocation;
    }
    return sanitized;
}

function sanitizedErrors(value: unknown, locale: ErrorLocale): ProblemError[] | null {
    if (value === undefined) {
        return null;
    }
    if (!Array.isArray(value)) {
        return null;
    }

    const errors: ProblemError[] = [];
    for (const item of value) {
        const sanitized = sanitizedFieldError(item, locale);
        if (!sanitized) {
            return null;
        }
        errors.push(sanitized);
    }
    return errors;
}

function sanitizedRecovery(value: unknown): ProblemRecovery | null {
    if (value === undefined) {
        return null;
    }
    if (!isRecord(value)) {
        return null;
    }
    const action = readOwn(value, "action");
    const retry = readOwn(value, "retry");
    if (!action.present || (action.value !== "CHECK_STATUS" && action.value !== "NONE")
        || !retry.present || !isRecord(retry.value)) {
        return null;
    }
    const mode = readOwn(retry.value, "mode");
    if (!mode.present || mode.value !== "NEVER") {
        return null;
    }
    return {
        action: action.value,
        retry: { mode: "NEVER" },
    };
}

function parseProblemDetailsInternal(
    value: unknown,
    httpStatus: number | undefined,
    locale: ErrorLocale,
): ProblemDetails | null {
    if (!isRecord(value)) {
        return null;
    }

    const type = readOwn(value, "type");
    const title = readOwn(value, "title");
    const status = readOwn(value, "status");
    const detail = readOwn(value, "detail");
    const code = readOwn(value, "code");
    const requestId = readOwn(value, "requestId");
    const params = readOwn(value, "params");
    const errors = readOwn(value, "errors");
    const outcome = readOwn(value, "outcome");
    const operationId = readOwn(value, "operationId");
    const recovery = readOwn(value, "recovery");

    if (!type.present || typeof type.value !== "string"
        || !title.present || !isSafeText(title.value)
        || !status.present || typeof status.value !== "number" || !Number.isInteger(status.value)
        || !detail.present || !isSafeText(detail.value)
        || !code.present || !isProblemCode(code.value)
        || !requestId.present || !isSafeIdentifier(requestId.value)
        || type.value !== PROBLEM_CATALOG[code.value].type
        || !statusIsAllowed(code.value, status.value)
        || (httpStatus !== undefined && (!Number.isInteger(httpStatus) || httpStatus !== status.value))
        || (params.present && !hasOnlyEmptyParams(params.value))) {
        return null;
    }

    const parsed: ProblemDetails = {
        type: PROBLEM_CATALOG[code.value].type,
        title: PROBLEM_CATALOG[code.value].title[locale],
        status: status.value,
        detail: PROBLEM_CATALOG[code.value].detail[locale],
        code: code.value,
        requestId: requestId.value,
        params: cloneParams(),
    };

    if (errors.present) {
        const sanitized = sanitizedErrors(errors.value, locale);
        if (!sanitized) {
            return null;
        }
        parsed.errors = sanitized;
    }
    if (outcome.present) {
        if (!isProblemOutcome(outcome.value)) {
            return null;
        }
        parsed.outcome = outcome.value;
    }
    if (operationId.present) {
        if (!isSafeIdentifier(operationId.value)) {
            return null;
        }
        parsed.operationId = operationId.value;
    }
    if (recovery.present) {
        const sanitized = sanitizedRecovery(recovery.value);
        if (!sanitized) {
            return null;
        }
        parsed.recovery = sanitized;
    }

    if (parsed.outcome === "UNKNOWN") {
        parsed.recovery = { action: "CHECK_STATUS", retry: { mode: "NEVER" } };
    }
    // Only validated, code-specific extensions are allowed through the BFF.
    if (parsed.code === "EMPLOYEE_PHONE_HELD_BY_DELETED") {
        const deletedEmployee = readOwn(value, "deletedEmployee").value;
        if (isRecord(deletedEmployee)) {
            const id = readOwn(deletedEmployee, "id").value;
            const name = readOwn(deletedEmployee, "name").value;
            if (typeof id === "number" && Number.isSafeInteger(id) && id > 0
                && typeof name === "string" && name.length > 0 && name.length <= MAX_DELETED_EMPLOYEE_NAME_LENGTH
                && !CONTROL_CHARACTER_PATTERN.test(name)) {
                parsed.deletedEmployee = { id, name };
            }
        }
    }
    if (parsed.code === "SERVICE_RECORD_START_DATE_LOCKED") {
        const startDateLock = readOwn(value, "startDateLock").value;
        if (isRecord(startDateLock)) {
            const serviceStarted = readOwn(startDateLock, "serviceStarted").value;
            const recordedSessionCount = readOwn(startDateLock, "recordedSessionCount").value;
            const finalized = readOwn(startDateLock, "finalized").value;
            if (typeof serviceStarted === "boolean"
                && typeof recordedSessionCount === "number" && Number.isSafeInteger(recordedSessionCount)
                && recordedSessionCount >= 0 && recordedSessionCount <= MAX_START_DATE_LOCK_SESSION_COUNT) {
                parsed.startDateLock = { serviceStarted, recordedSessionCount, ...(finalized === true ? { finalized } : {}) };
            }
        }
    }
    if (parsed.code === "VALIDATION_FAILED") {
        const serviceDateReason = readOwn(value, "serviceDateReason").value;
        if (serviceDateReason === "OUT_OF_RANGE" || serviceDateReason === "NOT_SERVICE_DAY"
            || serviceDateReason === "TAKEN" || serviceDateReason === "BEFORE_PREVIOUS"
            || serviceDateReason === "AFTER_NEXT" || serviceDateReason === "NO_ROOM_FOR_GAP") {
            parsed.serviceDateReason = serviceDateReason;
        }
    }
    return parsed;
}

/**
 * Validate and sanitize a server-supplied problem-details payload.
 * Unknown extension members are ignored.  Known text fields are always
 * replaced by the catalog copy, so server internals cannot reach a UI.
 */
export function parseProblemDetails(
    value: unknown,
    httpStatus?: number,
    locale: ErrorLocale = DEFAULT_LOCALE,
): ProblemDetails | null {
    return parseProblemDetailsInternal(value, httpStatus, localeOrDefault(locale));
}

function assertCreateInput(value: unknown): asserts value is CreateProblemDetailsInput {
    if (!isRecord(value)) {
        throw new TypeError("Problem details input must be an object");
    }
    const code = readOwn(value, "code");
    const requestId = readOwn(value, "requestId");
    if (!code.present || !isProblemCode(code.value)) {
        throw new TypeError("Problem details code must be registered");
    }
    if (!requestId.present || !isSafeIdentifier(requestId.value)) {
        throw new TypeError("Problem details requestId must be a safe identifier");
    }
}

function createProblemDetailsFromInput(input: CreateProblemDetailsInput): ProblemDetails {
    assertCreateInput(input);
    const locale = localeOrDefault(input.locale);
    const code = input.code;
    const status = input.status ?? PROBLEM_CATALOG[code].status;
    if (!statusIsAllowed(code, status)) {
        throw new TypeError("Problem details status does not match its code");
    }
    if (!hasOnlyEmptyParams(input.params)) {
        throw new TypeError("Problem details params must be empty");
    }

    const result: ProblemDetails = {
        type: PROBLEM_CATALOG[code].type,
        title: PROBLEM_CATALOG[code].title[locale],
        status,
        detail: PROBLEM_CATALOG[code].detail[locale],
        code,
        requestId: input.requestId,
        params: cloneParams(),
    };

    if (input.errors !== undefined) {
        const errors = sanitizedErrors(input.errors, locale);
        if (!errors) {
            throw new TypeError("Problem details errors are invalid");
        }
        result.errors = errors;
    }
    if (input.outcome !== undefined) {
        if (!isProblemOutcome(input.outcome)) {
            throw new TypeError("Problem details outcome is invalid");
        }
        result.outcome = input.outcome;
    }
    if (input.operationId !== undefined) {
        if (!isSafeIdentifier(input.operationId)) {
            throw new TypeError("Problem details operationId must be a safe identifier");
        }
        result.operationId = input.operationId;
    }
    if (input.recovery !== undefined) {
        const recovery = sanitizedRecovery(input.recovery);
        if (!recovery) {
            throw new TypeError("Problem details recovery is invalid");
        }
        result.recovery = recovery;
    }

    if (result.outcome === "UNKNOWN") {
        result.recovery = { action: "CHECK_STATUS", retry: { mode: "NEVER" } };
    }
    return result;
}

/**
 * Build a problem from caller-owned facts.  No request id, outcome, or
 * operation id is generated here; callers must provide each value they want
 * published.
 */
export function createProblemDetails(input: CreateProblemDetailsInput): ProblemDetails;
export function createProblemDetails(
    code: ProblemCode,
    requestId: string,
    options?: Omit<CreateProblemDetailsInput, "code" | "requestId">,
): ProblemDetails;
export function createProblemDetails(
    inputOrCode: CreateProblemDetailsInput | ProblemCode,
    requestId?: string,
    options: Omit<CreateProblemDetailsInput, "code" | "requestId"> = {},
): ProblemDetails {
    if (typeof inputOrCode === "string") {
        return createProblemDetailsFromInput({ ...options, code: inputOrCode, requestId: requestId as string });
    }
    return createProblemDetailsFromInput(inputOrCode);
}

function isCancellationError(error: unknown): boolean {
    if (!isRecord(error)) {
        return false;
    }
    const code = readOwn(error, "code");
    const name = readOwn(error, "name");
    let inheritedCode: unknown;
    let inheritedName: unknown;
    try {
        inheritedCode = (error as { code?: unknown }).code;
        inheritedName = (error as { name?: unknown }).name;
    } catch {
        inheritedCode = undefined;
        inheritedName = undefined;
    }
    return code.value === "ERR_CANCELED"
        || code.value === "ABORT_ERR"
        || name.value === "AbortError"
        || inheritedCode === "ERR_CANCELED"
        || inheritedCode === "ABORT_ERR"
        || inheritedName === "AbortError";
}

function isTransportError(error: unknown): boolean {
    if (!isRecord(error)) {
        return false;
    }
    if (isCancellationError(error)) {
        return true;
    }
    const code = readOwn(error, "code");
    const request = readOwn(error, "request");
    const isAxiosError = readOwn(error, "isAxiosError");
    const transportCodes = new Set([
        "ERR_NETWORK",
        "ECONNABORTED",
        "ECONNRESET",
        "ECONNREFUSED",
        "ENOTFOUND",
        "ETIMEDOUT",
        "EAI_AGAIN",
        "ECONNTERMINATED",
        "ERR_SOCKET_CLOSED",
        "ERR_INTERNET_DISCONNECTED",
        "NETWORK_ERR",
        "ABORT_ERR",
    ]);
    return (typeof code.value === "string" && transportCodes.has(code.value))
        || request.present
        || isAxiosError.value === true;
}

interface ResponseEnvelope {
    hasResponse: boolean;
    statusPresent: boolean;
    status?: number;
    data?: unknown;
}

function responseStatus(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 100 || value > 599) {
        return undefined;
    }
    return value;
}

function responseEnvelope(error: unknown): ResponseEnvelope {
    if (!isRecord(error)) {
        return { hasResponse: false, statusPresent: false };
    }

    const response = readOwn(error, "response");
    if (response.present && isRecord(response.value)) {
        const nestedStatus = readOwn(response.value, "status");
        const nestedData = readOwn(response.value, "data");
        return {
            hasResponse: nestedStatus.present || nestedData.present,
            statusPresent: nestedStatus.present,
            status: responseStatus(nestedStatus.value),
            data: nestedData.value,
        };
    }

    const directProblem = hasOwn(error, "type")
        || hasOwn(error, "requestId")
        || (hasOwn(error, "status")
            && hasOwn(error, "code")
            && hasOwn(error, "title")
            && hasOwn(error, "detail"));
    if (directProblem) {
        const directStatus = readOwn(error, "status");
        return {
            hasResponse: true,
            statusPresent: directStatus.present,
            status: responseStatus(directStatus.value),
            data: error,
        };
    }

    const status = readOwn(error, "status");
    const data = readOwn(error, "data");
    if (status.present || data.present) {
        return {
            hasResponse: true,
            statusPresent: status.present,
            status: responseStatus(status.value),
            data: data.value,
        };
    }


    return { hasResponse: false, statusPresent: false };
}

function parseJsonObject(value: unknown): unknown {
    if (typeof value !== "string") {
        return value;
    }
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
        return value;
    }
    try {
        return JSON.parse(trimmed) as unknown;
    } catch {
        return value;
    }
}

function originalString(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length === 0 || value.length > MAX_ORIGINAL_TEXT_LENGTH || CONTROL_CHARACTER_PATTERN.test(value)) {
        return undefined;
    }
    return value;
}

function originalCodeAndType(value: unknown): { code?: string; type?: string } {
    if (!isRecord(value)) {
        return {};
    }
    return {
        code: originalString(readOwn(value, "code").value),
        type: originalString(readOwn(value, "type").value),
    };
}

function resultWithAliases(result: NormalizedApiError): NormalizedApiError {
    // Keep the wire-facing result small while allowing UI code to use the
    // common `isCanceled`/`shouldSuppress` spellings without a second policy.
    Object.defineProperties(result, {
        isCanceled: { value: result.canceled, enumerable: false },
        shouldSuppress: { value: result.suppress, enumerable: false },
    });
    return result;
}

/**
 * Normalize server, transport, and local errors into one safe result.  A
 * malformed response is never promoted to a fabricated ProblemDetails object.
 */
export function normalizeApiError(
    error: unknown,
    options: NormalizeApiErrorOptions = {},
): NormalizedApiError {
    const operation: ApiOperation = options.operation === "read" ? "read" : "mutation";
    const locale = localeOrDefault(options.locale);
    const canceled = isCancellationError(error);
    const envelope = responseEnvelope(error);
    const body = parseJsonObject(envelope.data);
    const parsed = envelope.hasResponse && (!envelope.statusPresent || envelope.status !== undefined)
        ? parseProblemDetails(body, envelope.status, locale)
        : null;
    const aliases = originalCodeAndType(body);
    const origin: ApiErrorOrigin = envelope.hasResponse
        ? "server"
        : isTransportError(error)
            ? "transport"
            : "client";
    const result: NormalizedApiError = {
        origin,
        verified: parsed !== null,
        message: parsed
            ? resolveProblemMessage(parsed.code, locale)
            : canceled
                ? operation === "read"
                    ? READ_CANCELED_MESSAGES[locale]
                    : MUTATION_FAILURE_MESSAGES[locale]
                : resolveProblemMessage(undefined, { locale, operation }),
        canceled,
        suppress: canceled && operation === "read",
    };

    if (parsed) {
        result.problem = parsed;
        result.status = parsed.status;
        if (parsed.outcome !== undefined) {
            result.outcome = parsed.outcome;
        }
        if (parsed.recovery !== undefined) {
            result.recovery = parsed.recovery;
        }
    } else {
        if (envelope.status !== undefined) {
            result.status = envelope.status;
        }
        if (aliases.code !== undefined) {
            result.originalCode = aliases.code;
        }
        if (aliases.type !== undefined) {
            result.originalType = aliases.type;
        }
        if (operation === "mutation") {
            result.outcome = "UNKNOWN";
            result.recovery = { action: "CHECK_STATUS", retry: { mode: "NEVER" } };
        }
    }

    return resultWithAliases(result);
}

function problemCodeFromUnknown(value: unknown): ProblemCode | undefined {
    if (isProblemCode(value)) {
        return value;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const directProblem = parseProblemDetails(value);
    if (directProblem) return directProblem.code;
    const nestedProblem = parseProblemDetails(readOwn(value, "problem").value);
    if (nestedProblem) return nestedProblem.code;
    return undefined;
}

/**
 * Resolve a message solely from the registered catalog or a centralized safe
 * fallback.  Incoming title/detail strings and legacy message translations
 * are intentionally ignored.
 */
export function resolveProblemMessage(
    value: unknown,
    localeOrOptions: ErrorLocale | ResolveProblemMessageOptions = DEFAULT_LOCALE,
): string {
    const options: ResolveProblemMessageOptions = typeof localeOrOptions === "string"
        ? { locale: localeOrOptions }
        : isRecord(localeOrOptions)
            ? localeOrOptions as ResolveProblemMessageOptions
            : {};
    const locale = localeOrDefault(options.locale);
    const code = problemCodeFromUnknown(value);
    if (code) {
        return PROBLEM_CATALOG[code].detail[locale];
    }
    if (options.operation === "read") {
        return READ_FAILURE_MESSAGES[locale];
    }
    if (options.operation === "mutation") {
        return MUTATION_FAILURE_MESSAGES[locale];
    }
    return UNKNOWN_MESSAGES[locale];
}

export const SAFE_UNKNOWN_PROBLEM_MESSAGES = UNKNOWN_MESSAGES;
export const SAFE_READ_FAILURE_MESSAGES = READ_FAILURE_MESSAGES;
export const SAFE_MUTATION_FAILURE_MESSAGES = MUTATION_FAILURE_MESSAGES;
