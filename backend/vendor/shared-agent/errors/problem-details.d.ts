/**
 * Public problem-details contract shared by browser and server code.
 *
 * This module deliberately has no runtime dependencies.  In particular, the
 * parser is a small allow-list validator instead of a Zod schema so the
 * backend can vendor the file without pulling the shared package's UI
 * dependencies into its runtime bundle.
 */
export type ErrorLocale = "ko-KR" | "en-US";
export type ProblemCode = "REQUEST_INVALID" | "VALIDATION_FAILED" | "AUTH_REQUIRED" | "ACCESS_DENIED" | "RECEIPT_TEMPLATE_UNAVAILABLE" | "MESSAGE_SENDER_NOT_APPROVED" | "RESOURCE_NOT_FOUND" | "REQUEST_CONFLICT" | "METHOD_NOT_ALLOWED" | "REQUEST_EXPIRED" | "PAYLOAD_TOO_LARGE" | "MEDIA_TYPE_UNSUPPORTED" | "REQUEST_RATE_LIMITED" | "INTERNAL_ERROR" | "DEPENDENCY_UNAVAILABLE" | "UPSTREAM_INVALID_RESPONSE" | "UPSTREAM_TIMEOUT" | "CONTRACT_ALREADY_SIGNED" | "MESSAGE_SEND_NOT_STARTED" | "MESSAGE_SEND_UNCONFIRMED" | "MESSAGE_SEND_PARTIAL" | "MESSAGE_SEND_REJECTED" | "MESSAGE_SEND_ALREADY_REQUESTED" | "MESSAGE_REQUEST_KEY_CONFLICT" | "MESSAGE_RESEND_DELIVERY_UNCONFIRMED" | "MESSAGE_DEFAULT_RULE_DELETE_BLOCKED" | "CLIENT_SERVICE_PERIOD_INVALID" | "CLIENT_SERVICE_PERIOD_UNCOMPUTABLE" | "CLIENT_DURATION_OUT_OF_RANGE" | "CLIENT_DURATION_NEEDS_SERVICE_PERIOD" | "CLIENT_SERVICE_STATUS_INVALID" | "CLIENT_AREA_UNAVAILABLE" | "CLIENT_RETENTION_BLOCKED" | "CLIENT_SESSION_CUT_FIELDS_LOCKED" | "CLIENT_PHONE_ALREADY_REGISTERED" | "EMPLOYEE_PHONE_ALREADY_REGISTERED" | "EMPLOYEE_PHONE_HELD_BY_DELETED" | "EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED" | "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE" | "SERVICE_RECORD_WRITE_TARGET_CHANGED" | "EMPLOYEE_SCHEDULE_OVERLAP" | "SCHEDULE_RETENTION_BLOCKED" | "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE" | "INVALID_SCHEDULE_DATE" | "ALL_SESSIONS_SUBMITTED" | "REQUEST_NOT_PENDING" | "REQUEST_STALE" | "SERVICE_RECORD_FINALIZED" | "SERVICE_RECORD_IN_HOUSE" | "SERVICE_RECORD_START_DATE_LOCKED" | "SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION" | "CLIENT_END_DATE_CHANGE_STALE" | "CLIENT_END_DATE_CHANGE_DECISION_REQUIRED" | "CLIENT_END_DATE_NOT_SERVICE_DAY" | "CLIENT_END_DATE_SESSION_COUNT_MISMATCH" | "SERVICE_RECORD_END_DATE_REQUIRED" | "SERVICE_RECORD_DURATION_REQUIRED" | "SERVICE_RECORD_DURATION_CANNOT_DECREASE" | "CLIENT_ASSIGNMENT_REQUIRED" | "DOCUMENT_PROVIDER_MISMATCH" | "CLIENT_SERVICE_TERMINATED" | "EFORMSIGN_CREDENTIALS_SERVER_ONLY" | "EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY" | "INVALID_CUSTOMER_PHONE" | "INVALID_PROVIDER_PHONE" | "DOCUMENT_DISPATCH_IN_PROGRESS" | "DOCUMENT_LOCK_UNAVAILABLE" | "DOCUMENT_LOCK_LOST" | "DUPLICATE_PENDING_DOCUMENT" | "DISPATCH_ALREADY_ACCEPTED" | "DISPATCH_UNCERTAIN" | "REMOTE_DOCUMENT_UNCONFIRMED" | "DOCUMENT_LOCAL_PERSIST_FAILED" | "DOCUMENT_DISPATCH_FAILED" | "DOCUMENT_FINALIZE_IN_PROGRESS" | "EFORMSIGN_TERMINAL_FAILURE" | "DOCUMENT_FINALIZE_UNCONFIRMED" | "DOCUMENT_FINALIZE_FAILED" | "CONTRACT_END_DATE_BEFORE_START" | "PENDING_APPROVAL" | "ACCOUNT_REJECTED" | "ACCOUNT_PROFILE_INCOMPLETE" | "NO_ACCESSIBLE_BRANCH" | "AUTH_RESET_TOKEN_INVALID" | "AUTH_RESET_TOKEN_EXPIRED" | "AUTH_RESET_TOKEN_USED" | "HOLIDAY_NAME_REQUIRED" | "HOLIDAY_NOT_WEEKDAY" | "HOLIDAY_DATE_IN_PAST" | "HOLIDAY_YEAR_UNSUPPORTED" | "HOLIDAY_ALREADY_PUBLIC" | "HOLIDAY_NOT_PUBLIC" | "HOLIDAY_OVERRIDE_EXISTS" | "EMPLOYEE_ASSIGNMENT_UNAVAILABLE";
export type ProblemOutcome = "NOT_APPLIED" | "FAILED" | "PARTIALLY_APPLIED" | "UNKNOWN";
export type RecoveryAction = "CHECK_STATUS" | "NONE";
export type RetryMode = "NEVER";
export type ProblemErrorCode = "REQUIRED" | "INVALID_FORMAT" | "OUT_OF_RANGE" | "INVALID_VALUE" | "UNEXPECTED_FIELD";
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
    deletedEmployee?: {
        id: number;
        name: string;
    };
    /** finalized: the household has a finalized case, so its sessions can only move with the new start. */
    startDateLock?: {
        serviceStarted: boolean;
        recordedSessionCount: number;
        finalized?: true;
    };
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
export declare const PROBLEM_TYPE_BASE_URI = "https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#";
export declare const PROBLEM_CATALOG: Readonly<Record<ProblemCode, ProblemCatalogEntry>>;
/** Lower-case alias for consumers that prefer a value-style catalog name. */
export declare const problemCatalog: Readonly<Record<ProblemCode, ProblemCatalogEntry>>;
/** Generic alias kept for callers that import the contract's “catalog”. */
export declare const catalog: Readonly<Record<ProblemCode, ProblemCatalogEntry>>;
/**
 * Validate and sanitize a server-supplied problem-details payload.
 * Unknown extension members are ignored.  Known text fields are always
 * replaced by the catalog copy, so server internals cannot reach a UI.
 */
export declare function parseProblemDetails(value: unknown, httpStatus?: number, locale?: ErrorLocale): ProblemDetails | null;
/**
 * Build a problem from caller-owned facts.  No request id, outcome, or
 * operation id is generated here; callers must provide each value they want
 * published.
 */
export declare function createProblemDetails(input: CreateProblemDetailsInput): ProblemDetails;
export declare function createProblemDetails(code: ProblemCode, requestId: string, options?: Omit<CreateProblemDetailsInput, "code" | "requestId">): ProblemDetails;
/**
 * Normalize server, transport, and local errors into one safe result.  A
 * malformed response is never promoted to a fabricated ProblemDetails object.
 */
export declare function normalizeApiError(error: unknown, options?: NormalizeApiErrorOptions): NormalizedApiError;
/**
 * Resolve a message solely from the registered catalog or a centralized safe
 * fallback.  Incoming title/detail strings and legacy message translations
 * are intentionally ignored.
 */
export declare function resolveProblemMessage(value: unknown, localeOrOptions?: ErrorLocale | ResolveProblemMessageOptions): string;
export declare const SAFE_UNKNOWN_PROBLEM_MESSAGES: Readonly<Record<ErrorLocale, string>>;
export declare const SAFE_READ_FAILURE_MESSAGES: Readonly<Record<ErrorLocale, string>>;
export declare const SAFE_MUTATION_FAILURE_MESSAGES: Readonly<Record<ErrorLocale, string>>;
