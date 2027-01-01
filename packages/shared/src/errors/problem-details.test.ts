import {
    PROBLEM_CATALOG,
    ProblemCode,
    createProblemDetails,
    normalizeApiError,
    parseProblemDetails,
    resolveProblemMessage,
} from "./problem-details";

const REQUEST_ID = "req-bjj-319-001";

describe("problem details public contract", () => {
    it.each([
        { serviceStarted: true, recordedSessionCount: 3 },
        { serviceStarted: false, recordedSessionCount: 0 },
        { serviceStarted: true, recordedSessionCount: 10000 },
        { serviceStarted: true, recordedSessionCount: 3, finalized: true },
    ])("keeps the bounded start-date lock extension %j", (startDateLock) => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: REQUEST_ID });
        expect(parseProblemDetails({ ...problem, startDateLock: { ...startDateLock, secret: "dropped" }, unknown: true }, 409))
            .toEqual({ ...problem, startDateLock });
    });

    it.each([false, "true", 1, null])("keeps the start-date lock but only a true finalized flag: %j", (finalized) => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: REQUEST_ID });
        expect(parseProblemDetails({ ...problem, startDateLock: { serviceStarted: true, recordedSessionCount: 3, finalized } }, 409))
            .toEqual({ ...problem, startDateLock: { serviceStarted: true, recordedSessionCount: 3 } });
    });

    it.each([
        ...[-1, "3", 1.5, 10001, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, null, undefined, true]
            .map((recordedSessionCount) => ({ serviceStarted: true, recordedSessionCount })),
        ...["yes", 1, null, undefined]
            .map((serviceStarted) => ({ serviceStarted, recordedSessionCount: 3 })),
        { serviceStarted: true },
        { recordedSessionCount: 3 },
        {}, null, undefined, [], "invalid", 3,
        Object.assign([], { serviceStarted: true, recordedSessionCount: 3 }),
        Object.assign(Object.create({ serviceStarted: true }), { recordedSessionCount: 3 }),
        Object.assign(Object.create({ recordedSessionCount: 3 }), { serviceStarted: true }),
        Object.defineProperty({ recordedSessionCount: 3 }, "serviceStarted", { get() { throw new Error("unreadable"); } }),
        Object.defineProperty({ serviceStarted: true }, "recordedSessionCount", { get() { throw new Error("unreadable"); } }),
    ])("drops malformed start-date lock extension %j without rejecting the problem", (startDateLock) => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: REQUEST_ID });
        expect(parseProblemDetails({ ...problem, startDateLock }, 409)).toEqual(problem);
    });

    it("drops a start-date lock extension on another problem code", () => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_FINALIZED", requestId: REQUEST_ID });
        const startDateLock = { serviceStarted: true, recordedSessionCount: 3 };
        expect(parseProblemDetails({ ...problem, startDateLock }, 409)).toEqual(problem);
    });

    it("registers the in-house service record problem as Gone", () => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_IN_HOUSE", requestId: REQUEST_ID });
        expect(problem).toMatchObject({
            status: 410,
            type: "https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#service-record-in-house",
        });
        expect(parseProblemDetails(problem, 410)).toEqual(problem);
    });

    it("ignores an inherited start-date lock extension", () => {
        const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: REQUEST_ID });
        const payload = Object.assign(Object.create({ startDateLock: { serviceStarted: true, recordedSessionCount: 3 } }), problem);
        expect(parseProblemDetails(payload, 409)).toEqual(problem);
    });

    it("localizes the deleted employee phone conflict and only accepts its bounded extension", () => {
        const problem = createProblemDetails({ code: "EMPLOYEE_PHONE_HELD_BY_DELETED", requestId: REQUEST_ID });
        expect(problem.status).toBe(409);
        expect(problem.title).toBe("예전에 삭제된 기록이 있어요");
        expect(problem.detail).toBe("이전에 삭제된 제공인력이 이 전화번호를 사용했어요. 복원하거나 새 관리사로 등록할 수 있어요.");
        expect(createProblemDetails({ code: problem.code, requestId: REQUEST_ID, locale: "en-US" }).detail).toBe(
            "A previously deleted provider used this phone number. You can restore them or register a new caregiver.",
        );
        const deletedEmployee = { id: 7, name: "<b>plain text</b>" };
        expect(parseProblemDetails({ ...problem, deletedEmployee: { ...deletedEmployee, secret: "dropped" }, unknown: true }, 409))
            .toEqual({ ...problem, deletedEmployee });
        expect(parseProblemDetails({ ...createProblemDetails({ code: "EMPLOYEE_PHONE_ALREADY_REGISTERED", requestId: REQUEST_ID }), deletedEmployee }, 409))
            .not.toHaveProperty("deletedEmployee");
    });

    it.each([
        { id: 0, name: "name" }, { id: -1, name: "name" }, { id: 1.5, name: "name" },
        { id: "1", name: "name" }, { id: 1, name: "x".repeat(101) }, { id: 1, name: 1 },
        ...["", "name\u0000", "name\t", "name\n", "name\r", "name\u001f", "name\u007f"].map((name) => ({ id: 1, name })),
        null, {},
    ])("drops invalid deleted employee extension %j", (deletedEmployee) => {
        const problem = createProblemDetails({ code: "EMPLOYEE_PHONE_HELD_BY_DELETED", requestId: REQUEST_ID });
        expect(parseProblemDetails({ ...problem, deletedEmployee }, 409)).toEqual(problem);
    });

    it("accepts a deleted employee name at the 100-character boundary", () => {
        const problem = createProblemDetails({ code: "EMPLOYEE_PHONE_HELD_BY_DELETED", requestId: REQUEST_ID });
        const deletedEmployee = { id: 1, name: "김".repeat(100) };
        expect(parseProblemDetails({ ...problem, deletedEmployee }, 409)).toEqual({ ...problem, deletedEmployee });
    });
    it("localizes the default SMS rule delete conflict and preserves its refusal contract", () => {
        const problem = createProblemDetails({ code: "MESSAGE_DEFAULT_RULE_DELETE_BLOCKED", requestId: REQUEST_ID, outcome: "NOT_APPLIED" });
        expect(problem.status).toBe(409);
        expect(problem.detail).toBe("기본 문자 규칙은 삭제할 수 없어요. 대신 비활성화해 주세요.");
        expect(parseProblemDetails(problem, 409)).toEqual(problem);
        expect(normalizeApiError({ response: { status: 409, data: problem } }, { operation: "mutation" })).toMatchObject({ verified: true, message: problem.detail });
    });
    it("creates a localized, catalog-backed problem with empty params", () => {
        const problem = createProblemDetails({
            code: "AUTH_REQUIRED",
            requestId: REQUEST_ID,
            locale: "en-US",
        });

        expect(problem).toEqual({
            type: PROBLEM_CATALOG.AUTH_REQUIRED.type,
            title: "Authentication required",
            status: 401,
            detail: "Sign in before sending the request.",
            code: "AUTH_REQUIRED",
            requestId: REQUEST_ID,
            params: {},
        });
    });

    it("validates status and identifiers when creating a problem", () => {
        expect(() => createProblemDetails({ code: "REQUEST_INVALID", requestId: "" })).toThrow(TypeError);
        expect(() => createProblemDetails({ code: "REQUEST_INVALID", requestId: "req with spaces" })).toThrow(TypeError);
        expect(() => createProblemDetails({ code: "REQUEST_INVALID", requestId: REQUEST_ID, status: 422 })).toThrow(TypeError);
        expect(() => createProblemDetails({ code: "VALIDATION_FAILED", requestId: REQUEST_ID, status: 422 })).not.toThrow();
    });

    it("preserves and sanitizes every field error without exposing raw values", () => {
        const problem = createProblemDetails({
            code: "VALIDATION_FAILED",
            requestId: REQUEST_ID,
            errors: [
                { pointer: "/email", code: "INVALID_FORMAT", detail: "email=alice@example.com" },
                { pointer: "/name~1display", code: "REQUIRED", detail: "password=secret" },
            ],
        });

        expect(problem.errors).toEqual([
            { pointer: "/email", code: "INVALID_FORMAT", detail: "입력 형식이 올바르지 않아요." },
            { pointer: "/name~1display", code: "REQUIRED", detail: "필수 항목이에요." },
        ]);
        expect(JSON.stringify(problem)).not.toContain("alice@example.com");
        expect(JSON.stringify(problem)).not.toContain("secret");
    });

    it("parses only a validated catalog problem and strips extensions", () => {
        const parsed = parseProblemDetails({
            type: PROBLEM_CATALOG.REQUEST_CONFLICT.type,
            title: "attacker title",
            status: 409,
            detail: "stack trace and token=secret",
            code: "REQUEST_CONFLICT",
            requestId: REQUEST_ID,
            operationId: "contracts.dispatch",
            errors: [
                { pointer: "/contract", code: "INVALID_VALUE", detail: "raw value", location: "body", value: "secret" },
            ],
            params: {},
            debug: "do not keep",
        }, 409);

        expect(parsed).toEqual({
            type: PROBLEM_CATALOG.REQUEST_CONFLICT.type,
            title: "요청을 완료할 수 없어요",
            status: 409,
            detail: "현재 데이터 상태와 요청이 충돌해 처리할 수 없어요.",
            code: "REQUEST_CONFLICT",
            requestId: REQUEST_ID,
            operationId: "contracts.dispatch",
            errors: [
                { pointer: "/contract", code: "INVALID_VALUE", detail: "허용되지 않는 값이에요.", location: "body" },
            ],
            params: {},
        });
    });

    it("supports validation status 422 and rejects mismatched or unknown values", () => {
        const valid = createProblemDetails({ code: "VALIDATION_FAILED", requestId: REQUEST_ID, status: 422, locale: "en-US" });
        expect(parseProblemDetails(valid, 422, "en-US")).toEqual(valid);
        expect(parseProblemDetails({ ...valid, code: "UNKNOWN_CODE" }, 422)).toBeNull();
        expect(parseProblemDetails({ ...valid, type: `${valid.type}-wrong` }, 422)).toBeNull();
        expect(parseProblemDetails({ ...valid, status: 400 }, 422)).toBeNull();
        expect(parseProblemDetails({ ...valid, params: { leaked: true } }, 422)).toBeNull();
    });

    it("rejects malformed pointers, field codes, locations, actions, and retry modes", () => {
        const base = createProblemDetails({ code: "VALIDATION_FAILED", requestId: REQUEST_ID });
        expect(parseProblemDetails({ ...base, errors: [{ pointer: "not-a-pointer", code: "REQUIRED", detail: "x" }] }, 400)).toBeNull();
        expect(parseProblemDetails({ ...base, errors: [{ pointer: "/field~2", code: "REQUIRED", detail: "x" }] }, 400)).toBeNull();
        expect(parseProblemDetails({ ...base, errors: [{ pointer: "/field", code: "SECRET", detail: "x" }] }, 400)).toBeNull();
        expect(parseProblemDetails({ ...base, errors: [{ pointer: "/field", code: "REQUIRED", detail: "x", location: "header" }] }, 400)).toBeNull();
        expect(parseProblemDetails({ ...base, recovery: { action: "RETRY", retry: { mode: "ALWAYS" } } }, 400)).toBeNull();
        expect(parseProblemDetails({ ...base, recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" }, endpoint: "/unsafe" } }, 400)).toEqual({
            ...base,
            recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" } },
        });
    });

    it("normalizes valid server responses and keeps invalid code/type separate", () => {
        const valid = createProblemDetails({
            code: "RESOURCE_NOT_FOUND",
            requestId: REQUEST_ID,
            locale: "en-US",
        });
        const normalized = normalizeApiError({ response: { status: 404, data: { ...valid, title: "fake", detail: "secret" } } }, { locale: "en-US", operation: "read" });

        expect(normalized.origin).toBe("server");
        expect(normalized.verified).toBe(true);
        expect(normalized.problem).toEqual(valid);
        expect(normalized.message).toBe("The requested resource could not be found.");
        expect(normalized.outcome).toBeUndefined();

        const invalid = normalizeApiError({ status: 400, data: { code: "MADE_UP", type: "https://attacker.invalid", status: 400, requestId: REQUEST_ID, title: "x", detail: "x" } });
        expect(invalid.verified).toBe(false);
        expect(invalid.origin).toBe("server");
        expect(invalid.originalCode).toBe("MADE_UP");
        expect(invalid.originalType).toBe("https://attacker.invalid");
        expect(invalid.problem).toBeUndefined();
    });

    it("keeps mutation outcomes conservative and never fabricates status or request id", () => {
        const normalized = normalizeApiError(new Error("database failed"), { operation: "mutation" });

        expect(normalized.origin).toBe("client");
        expect(normalized.verified).toBe(false);
        expect(normalized.outcome).toBe("UNKNOWN");
        expect(normalized.recovery).toEqual({ action: "CHECK_STATUS", retry: { mode: "NEVER" } });
        expect(normalized.status).toBeUndefined();
        expect(normalized.problem).toBeUndefined();
        expect("requestId" in normalized).toBe(false);
        expect(normalized.message).toBe("에러로 정상적으로 처리되지 않았어요. 확인 후 다시 시도해 주세요.");
        expect(normalizeApiError(new Error("database failed"), { locale: "en-US", operation: "mutation" }).message)
            .toBe("Something went wrong and the request wasn't completed. Please check and try again.");
    });

    it("uses safe read messages for empty, HTML, and transport responses", () => {
        expect(normalizeApiError({ response: { status: 502, data: "<html>bad gateway</html>" } }, { operation: "read" }).message)
            .toBe("요청한 정보를 불러오지 못했어요.");
        expect(normalizeApiError({ response: { status: 503, data: "" } }, { operation: "read", locale: "en-US" }).message)
            .toBe("We couldn’t load the requested information.");
        expect(normalizeApiError({ code: "ECONNRESET" }, { operation: "read" }).origin).toBe("transport");
    });

    it("marks cancellation and suppresses it only for reads", () => {
        const read = normalizeApiError({ code: "ERR_CANCELED", message: "cancelled" }, { operation: "read" });
        expect(read.canceled).toBe(true);
        expect(read.suppress).toBe(true);
        expect(read.outcome).toBeUndefined();

        const mutation = normalizeApiError(Object.assign(new Error("aborted"), { name: "AbortError" }), { operation: "mutation" });
        expect(mutation.canceled).toBe(true);
        expect(mutation.suppress).toBe(false);
        expect(mutation.outcome).toBe("UNKNOWN");
    });

    it("resolves only catalog messages and does not perform legacy translation", () => {
        expect(resolveProblemMessage("INTERNAL_ERROR", "en-US")).toBe("Something unexpected happened while processing your request.");
        expect(resolveProblemMessage({ code: "INTERNAL_ERROR", detail: "PrismaClientKnownRequestError" }, "ko-KR")).toBe("요청 처리 결과를 확인할 수 없어요.");
        expect(resolveProblemMessage("legacy message", { locale: "en-US", operation: "read" })).toBe("We couldn’t load the requested information.");
    });

    it("contains safe bilingual SMS outcome entries with empty params", () => {
        const smsCodes: ProblemCode[] = [
            "MESSAGE_SEND_NOT_STARTED",
            "MESSAGE_SEND_UNCONFIRMED",
            "MESSAGE_SEND_PARTIAL",
            "MESSAGE_SEND_REJECTED",
            "MESSAGE_SEND_ALREADY_REQUESTED",
            "MESSAGE_REQUEST_KEY_CONFLICT",
            "MESSAGE_RESEND_DELIVERY_UNCONFIRMED",
        ];
        for (const code of smsCodes) {
            const problem = createProblemDetails({ code, requestId: REQUEST_ID });
            expect(problem.params).toEqual({});
            expect(problem.detail).not.toMatch(/Aligo|error|provider|token|stack/i);
            expect(PROBLEM_CATALOG[code].title["ko-KR"]).toEqual(expect.any(String));
            expect(PROBLEM_CATALOG[code].title["en-US"]).toEqual(expect.any(String));
        }
    });
});

describe("catalog coverage", () => {
    const codes: ProblemCode[] = [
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
        "EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED",
        "EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE",
        "SERVICE_RECORD_WRITE_TARGET_CHANGED",
        "EMPLOYEE_SCHEDULE_OVERLAP",
        "SCHEDULE_RETENTION_BLOCKED",
        "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE",
        "INVALID_SCHEDULE_DATE",
        "ALL_SESSIONS_SUBMITTED",
        "REQUEST_NOT_PENDING",
        "REQUEST_STALE",
        "SERVICE_RECORD_FINALIZED",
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
        // Registered headless dispatch codes (EM-CAT-03; reason-token SCREAMING counterparts). BJJ-319 phase 5-4a.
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
        // Registered completion end-date guard (review fix, 2026-12-29).
        "CONTRACT_END_DATE_BEFORE_START",
        // Registered account-state and reset-link codes (EM-CAT-03; shipped auth identifiers). BJJ-319 phase 6d2.
        "PENDING_APPROVAL",
        "ACCOUNT_REJECTED",
        "ACCOUNT_PROFILE_INCOMPLETE",
        "NO_ACCESSIBLE_BRANCH",
        "AUTH_RESET_TOKEN_INVALID",
        "AUTH_RESET_TOKEN_EXPIRED",
        "AUTH_RESET_TOKEN_USED",
    ];

    it.each(codes)("contains a complete bilingual entry for %s", (code) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${code.toLowerCase().replaceAll("_", "-")}`);
        expect(entry.title["ko-KR"]).toEqual(expect.any(String));
        expect(entry.title["en-US"]).toEqual(expect.any(String));
        expect(entry.detail["ko-KR"]).toMatch(/요\.$/);
        expect(entry.detail["en-US"]).toEqual(expect.any(String));
    });

    it("names the submitted-session limit and retires the old Korean title", () => {
        expect(PROBLEM_CATALOG.SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION.title["ko-KR"])
            .toBe("제출된 회차의 날짜보다 이전으로 수정할 수 없어요");
        expect(Object.values(PROBLEM_CATALOG).map(({ title }) => title["ko-KR"]))
            .not.toContain("종료일을 앞당길 수 없어요");
    });

    it("allows the last submitted session's date in both refusal details", () => {
        expect(PROBLEM_CATALOG.SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION.detail).toEqual({
            "ko-KR": "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
            "en-US": "The end date must be on or after the date of the last submitted session.",
        });
    });

    it("round-trips the re-addressing conflict at status 409", () => {
        const code = "MESSAGE_RESEND_DELIVERY_UNCONFIRMED";
        const problem = createProblemDetails({ code, requestId: REQUEST_ID });
        expect(problem).toMatchObject({ code, status: 409 });
        expect(parseProblemDetails(problem, 409)).toEqual(problem);
    });

    const CLIENT_STATUS_400_CODES: Array<[ProblemCode, string]> = [
        ["CLIENT_SERVICE_PERIOD_INVALID", "client-service-period-invalid"],
        ["CLIENT_SERVICE_PERIOD_UNCOMPUTABLE", "client-service-period-uncomputable"],
        ["CLIENT_DURATION_OUT_OF_RANGE", "client-duration-out-of-range"],
        ["CLIENT_DURATION_NEEDS_SERVICE_PERIOD", "client-duration-needs-service-period"],
        ["CLIENT_SERVICE_STATUS_INVALID", "client-service-status-invalid"],
        ["CLIENT_AREA_UNAVAILABLE", "client-area-unavailable"],
    ];

    it.each(CLIENT_STATUS_400_CODES)("registers %s as status 400 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(400);
        expect(entry.statuses).toEqual([400]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const CLIENT_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["CLIENT_RETENTION_BLOCKED", "client-retention-blocked"],
        ["CLIENT_SESSION_CUT_FIELDS_LOCKED", "client-session-cut-fields-locked"],
        ["CLIENT_PHONE_ALREADY_REGISTERED", "client-phone-already-registered"],
    ];

    it.each(CLIENT_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    it("explains the session cut field lock in Korean", () => {
        expect(PROBLEM_CATALOG.CLIENT_SESSION_CUT_FIELDS_LOCKED.detail["ko-KR"])
            .toBe("회차 조정으로 바뀐 서비스 일수·금액은 바꿀 수 없어요.");
    });

    const EMPLOYEE_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["EMPLOYEE_PHONE_ALREADY_REGISTERED", "employee-phone-already-registered"],
        ["EMPLOYEE_ACTIVE_ASSIGNMENT_BLOCKED", "employee-active-assignment-blocked"],
    ];

    it.each(EMPLOYEE_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const ASSIGNMENT_STATUS_CODES: Array<[ProblemCode, number, string]> = [
        ["EMPLOYEE_ASSIGNMENT_NOT_ELIGIBLE", 400, "employee-assignment-not-eligible"],
        ["SERVICE_RECORD_WRITE_TARGET_CHANGED", 409, "service-record-write-target-changed"],
    ];

    it.each(ASSIGNMENT_STATUS_CODES)("registers %s as status %s with kebab-case type anchor", (code, status, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(status);
        expect(entry.statuses).toEqual([status]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const AUTH_STATUS_403_CODES: Array<[ProblemCode, string]> = [
        ["PENDING_APPROVAL", "pending-approval"],
        ["ACCOUNT_REJECTED", "account-rejected"],
        ["ACCOUNT_PROFILE_INCOMPLETE", "account-profile-incomplete"],
        ["NO_ACCESSIBLE_BRANCH", "no-accessible-branch"],
    ];

    it.each(AUTH_STATUS_403_CODES)("registers %s as status 403 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(403);
        expect(entry.statuses).toEqual([403]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const AUTH_STATUS_400_CODES: Array<[ProblemCode, string]> = [
        ["AUTH_RESET_TOKEN_INVALID", "auth-reset-token-invalid"],
        ["AUTH_RESET_TOKEN_EXPIRED", "auth-reset-token-expired"],
        ["AUTH_RESET_TOKEN_USED", "auth-reset-token-used"],
    ];

    it.each(AUTH_STATUS_400_CODES)("registers %s as status 400 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(400);
        expect(entry.statuses).toEqual([400]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const SCHEDULE_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["EMPLOYEE_SCHEDULE_OVERLAP", "employee-schedule-overlap"],
        ["SCHEDULE_RETENTION_BLOCKED", "schedule-retention-blocked"],
    ];

    it.each(SCHEDULE_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const SCHEDULE_CHANGE_STATUS_400_CODES: Array<[ProblemCode, string]> = [
        ["INVALID_SCHEDULE_DATE", "invalid-schedule-date"],
    ];

    it.each(SCHEDULE_CHANGE_STATUS_400_CODES)("registers %s as status 400 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(400);
        expect(entry.statuses).toEqual([400]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const SCHEDULE_CHANGE_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE", "service-record-planned-date-unavailable"],
        ["ALL_SESSIONS_SUBMITTED", "all-sessions-submitted"],
        ["REQUEST_NOT_PENDING", "request-not-pending"],
        ["REQUEST_STALE", "request-stale"],
    ];

    it.each(SCHEDULE_CHANGE_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const SERVICE_RECORD_PERIOD_LOCK_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["SERVICE_RECORD_FINALIZED", "service-record-finalized"],
        ["SERVICE_RECORD_START_DATE_LOCKED", "service-record-start-date-locked"],
        ["SERVICE_RECORD_END_DATE_BEFORE_LOCKED_SESSION", "service-record-end-date-before-locked-session"],
        ["CLIENT_END_DATE_CHANGE_STALE", "client-end-date-change-stale"],
        ["CLIENT_END_DATE_CHANGE_DECISION_REQUIRED", "client-end-date-change-decision-required"],
        ["CLIENT_END_DATE_NOT_SERVICE_DAY", "client-end-date-not-service-day"],
        ["CLIENT_END_DATE_SESSION_COUNT_MISMATCH", "client-end-date-session-count-mismatch"],
        ["SERVICE_RECORD_END_DATE_REQUIRED", "service-record-end-date-required"],
        ["SERVICE_RECORD_DURATION_REQUIRED", "service-record-duration-required"],
        ["SERVICE_RECORD_DURATION_CANNOT_DECREASE", "service-record-duration-cannot-decrease"],
    ];

    it.each(SERVICE_RECORD_PERIOD_LOCK_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const CONTRACT_SEND_GUARD_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["CLIENT_ASSIGNMENT_REQUIRED", "client-assignment-required"],
        ["DOCUMENT_PROVIDER_MISMATCH", "document-provider-mismatch"],
        ["CLIENT_SERVICE_TERMINATED", "client-service-terminated"],
    ];

    it.each(CONTRACT_SEND_GUARD_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const HOLIDAY_STATUS_400_CODES: Array<[ProblemCode, string]> = [
        ["HOLIDAY_NAME_REQUIRED", "holiday-name-required"],
        ["HOLIDAY_NOT_WEEKDAY", "holiday-not-weekday"],
    ];

    it.each(HOLIDAY_STATUS_400_CODES)("registers %s as status 400 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(400);
        expect(entry.statuses).toEqual([400]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const HOLIDAY_STATUS_409_CODES: Array<[ProblemCode, string]> = [
        ["HOLIDAY_DATE_IN_PAST", "holiday-date-in-past"],
        ["HOLIDAY_YEAR_UNSUPPORTED", "holiday-year-unsupported"],
        ["HOLIDAY_ALREADY_PUBLIC", "holiday-already-public"],
        ["HOLIDAY_NOT_PUBLIC", "holiday-not-public"],
        ["HOLIDAY_OVERRIDE_EXISTS", "holiday-override-exists"],
    ];

    it.each(HOLIDAY_STATUS_409_CODES)("registers %s as status 409 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(409);
        expect(entry.statuses).toEqual([409]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const EFORMSIGN_TOMBSTONE_STATUS_410_CODES: Array<[ProblemCode, string]> = [
        ["EFORMSIGN_CREDENTIALS_SERVER_ONLY", "eformsign-credentials-server-only"],
        ["EFORMSIGN_PROVIDER_OPERATION_SERVER_ONLY", "eformsign-provider-operation-server-only"],
    ];

    it.each(EFORMSIGN_TOMBSTONE_STATUS_410_CODES)("registers %s as status 410 with kebab-case type anchor", (code, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(410);
        expect(entry.statuses).toEqual([410]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    const HEADLESS_DISPATCH_STATUS_CODES: Array<[ProblemCode, number, string]> = [
        ["INVALID_CUSTOMER_PHONE", 400, "invalid-customer-phone"],
        ["INVALID_PROVIDER_PHONE", 400, "invalid-provider-phone"],
        ["DOCUMENT_DISPATCH_IN_PROGRESS", 409, "document-dispatch-in-progress"],
        ["DOCUMENT_LOCK_UNAVAILABLE", 503, "document-lock-unavailable"],
        ["DOCUMENT_LOCK_LOST", 409, "document-lock-lost"],
        ["DUPLICATE_PENDING_DOCUMENT", 409, "duplicate-pending-document"],
        ["DISPATCH_ALREADY_ACCEPTED", 409, "dispatch-already-accepted"],
        ["DISPATCH_UNCERTAIN", 502, "dispatch-uncertain"],
        ["REMOTE_DOCUMENT_UNCONFIRMED", 502, "remote-document-unconfirmed"],
        ["DOCUMENT_LOCAL_PERSIST_FAILED", 502, "document-local-persist-failed"],
        ["DOCUMENT_DISPATCH_FAILED", 502, "document-dispatch-failed"],
    ];

    it.each(HEADLESS_DISPATCH_STATUS_CODES)("registers %s as status %s with kebab-case type anchor", (code, status, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(status);
        expect(entry.statuses).toEqual([status]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });

    it("sends a changed start date to 문서 수정, on either screen, before a new contract", () => {
        const { detail } = PROBLEM_CATALOG.CONTRACT_END_DATE_BEFORE_START;
        expect(detail["ko-KR"]).toContain(
            "서비스 시작일 자체가 바뀌었다면, 검토 필요 상태에서는 [문서 수정]으로 계약 시작일과 서비스 기간을 고치고 그 밖에는 계약서를 새로 작성해야 해요.",
        );
        expect(detail["en-US"]).toContain("with Edit document while the contract is awaiting review");
    });

    const HEADLESS_FINALIZE_STATUS_CODES: Array<[ProblemCode, number, string]> = [
        ["DOCUMENT_FINALIZE_IN_PROGRESS", 409, "document-finalize-in-progress"],
        ["EFORMSIGN_TERMINAL_FAILURE", 502, "eformsign-terminal-failure"],
        ["DOCUMENT_FINALIZE_UNCONFIRMED", 502, "document-finalize-unconfirmed"],
        ["DOCUMENT_FINALIZE_FAILED", 502, "document-finalize-failed"],
        ["CONTRACT_END_DATE_BEFORE_START", 409, "contract-end-date-before-start"],
    ];

    it.each(HEADLESS_FINALIZE_STATUS_CODES)("registers %s as status %s with kebab-case type anchor", (code, status, anchor) => {
        const entry = PROBLEM_CATALOG[code];
        expect(entry.status).toBe(status);
        expect(entry.statuses).toEqual([status]);
        expect(entry.type).toBe(`https://github.com/jaino-song/babyjamjam-admin/blob/main/docs/error-management.md#${anchor}`);
    });
});


describe("uncertain outcome recovery invariant", () => {
    it("defaults and conservatively normalizes UNKNOWN recovery in every entry point", () => {
        const expected = { action: "CHECK_STATUS", retry: { mode: "NEVER" } };
        const problem = createProblemDetails({ code: "INTERNAL_ERROR", requestId: "request-unknown", outcome: "UNKNOWN" });
        expect(problem.recovery).toEqual(expected);
        const missing = { ...problem, recovery: undefined };
        delete missing.recovery;
        expect(parseProblemDetails(missing)?.recovery).toEqual(expected);
        expect(parseProblemDetails({
            ...problem,
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        })?.recovery).toEqual(expected);
        expect(normalizeApiError(missing).recovery).toEqual(expected);
    });
});
