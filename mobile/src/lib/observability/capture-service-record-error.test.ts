const mockScope = {
  setLevel: jest.fn(),
  setTag: jest.fn<void, [string, string]>(),
  setContext: jest.fn<void, [string, Record<string, unknown>]>(),
  setFingerprint: jest.fn(),
};
const mockCaptureException = jest.fn();
const mockFlush = jest.fn().mockResolvedValue(true);

jest.mock("@sentry/nextjs", () => ({
  withScope: (callback: (scope: typeof mockScope) => void) => callback(mockScope),
  captureException: (error: unknown) => mockCaptureException(error),
  flush: (timeout: number) => mockFlush(timeout),
}));

import {
  captureAndFlushApiError,
  captureApiError,
  captureSessionRefreshNetworkError,
  captureAndFlushServiceRecordError,
  captureServiceRecordError,
  captureServiceRecordResponseError,
  getServiceRecordOperation,
} from "./capture-service-record-error";
import { sanitizeSentryEvent } from "./sentry-config";

const requestContext = {
  operation: "context",
  method: "GET",
  path: "/api/service-record/[Filtered]/context",
} as const;

function getScopedEvent() {
  return {
    tags: Object.fromEntries(mockScope.setTag.mock.calls),
    contexts: Object.fromEntries(mockScope.setContext.mock.calls),
  };
}

function createAxiosError(options: {
  status?: number;
  code?: string;
  method?: string;
  url?: string;
}): Error {
  return Object.assign(new Error("Request failed"), {
    isAxiosError: true,
    code: options.code,
    config: {
      method: options.method ?? "get",
      url: options.url ?? "/dashboard",
    },
    response: options.status ? { status: options.status } : undefined,
    toJSON: () => ({}),
  });
}

describe("captureServiceRecordError", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFlush.mockResolvedValue(true);
  });

  afterEach(() => jest.restoreAllMocks());

  it("ignores expected client errors and unrelated API paths", () => {
    captureServiceRecordError(createAxiosError({
      status: 409,
      url: "/service-record/context",
    }));
    captureServiceRecordError(createAxiosError({
      status: 503,
      url: "/dashboard",
    }));

    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("captures unexpected service-record API failures without the access token", () => {
    captureServiceRecordError(createAxiosError({
      status: 503,
      method: "post",
      url: "/service-record/efl_secret/sessions/1/submit",
    }));

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockScope.setTag).toHaveBeenCalledWith("feature", "service-records");
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", {
      operation: "submit-session",
      method: "POST",
      path: "/service-record/[Filtered]/sessions/[Filtered]/submit",
      status: 503,
      code: null,
      runtime: "browser",
      errorKind: "http",
      errorName: "Error",
      errorDetail: null,
      online: navigator.onLine,
      visibility: document.visibilityState,
    });
    expect(mockScope.setTag).toHaveBeenCalledWith("operation", "submit-session");
  });

  it("labels an Axios DELETE failure as delete-session and redacts identifiers", () => {
    captureServiceRecordError(createAxiosError({
      status: 503,
      method: "delete",
      url: "/service-record/efl_secret/sessions/1",
    }));

    expect(mockScope.setTag).toHaveBeenCalledWith("operation", "delete-session");
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", expect.objectContaining({
      operation: "delete-session",
      method: "DELETE",
      path: "/service-record/[Filtered]/sessions/[Filtered]",
    }));
  });

  it("captures resolved 5xx responses but ignores resolved 4xx responses", () => {
    captureServiceRecordResponseError(
      { status: 503 },
      {
        operation: "context",
        method: "GET",
        path: "/api/service-record/[Filtered]/context",
      },
    );
    captureServiceRecordResponseError(
      { status: 401 },
      {
        operation: "verify",
        method: "POST",
        path: "/api/service-record/[Filtered]/verify",
      },
    );

    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockScope.setTag).toHaveBeenCalledWith("status_code", "503");
    expect(mockScope.setTag).toHaveBeenCalledWith("operation", "context");
    expect(mockScope.setTag).toHaveBeenCalledWith("error_kind", "http");
    expect(mockScope.setTag).toHaveBeenCalledWith("error_name", "Error");
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", expect.objectContaining({
      errorKind: "http",
      errorName: "Error",
      errorDetail: null,
    }));
  });

  it.each([
    ["a fetch TypeError", "network", "TypeError", new TypeError("Failed to fetch"), requestContext],
    ["an AbortError", "abort", "AbortError", new DOMException("The operation was aborted.", "AbortError"), requestContext],
    ["a TimeoutError", "timeout", "TimeoutError", new DOMException("The operation timed out.", "TimeoutError"), requestContext],
    ["Axios ECONNABORTED", "timeout", "Error", createAxiosError({ code: "ECONNABORTED", url: requestContext.path }), undefined],
    ["Axios ETIMEDOUT", "timeout", "Error", createAxiosError({ code: "ETIMEDOUT", url: requestContext.path }), undefined],
    ["Axios ERR_NETWORK", "network", "Error", createAxiosError({ code: "ERR_NETWORK", url: requestContext.path }), undefined],
    ["a TypeError with HTTP 503", "http", "TypeError", new TypeError("Failed to fetch"), { ...requestContext, status: 503 }],
    ["an ordinary Error", "other", "Error", new Error("boom"), requestContext],
    ["a thrown string", "other", "unknown", "boom", requestContext],
  ] as const)("classifies %s as %s on both scope fields", (_label, kind, name, error, context) => {
    expect(captureServiceRecordError(error, context)).toBe(true);
    expect(mockScope.setTag).toHaveBeenCalledWith("error_kind", kind);
    expect(mockScope.setTag).toHaveBeenCalledWith("error_name", name);
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", expect.objectContaining({
      errorKind: kind,
      errorName: name,
    }));
  });

  it.each([
    ["TypeError", new TypeError("Cannot read properties of undefined (reading 'sessions')")],
    ["AbortError", new DOMException("The operation was aborted during render.", "AbortError")],
  ])("keeps a render %s out of request failure diagnostics", (name, error) => {
    captureServiceRecordError(error, {
      operation: "render",
      method: "RENDER",
      path: "/service-record/[Filtered]",
    });

    const event = getScopedEvent();
    expect(event.tags).toMatchObject({ error_kind: "other", error_name: name });
    expect(event.contexts.serviceRecord).toMatchObject({ errorKind: "other", errorName: name, errorDetail: null });
    expect(JSON.stringify(event)).not.toContain(error.message);
    expect(mockScope.setFingerprint).not.toHaveBeenCalled();
  });

  it("sanitizes the original name before limiting it to 64 characters", () => {
    const error = Object.assign(new Error("failed"), { name: `Bearer fake-name-credential ${"N".repeat(70)}` });
    const name = `Bearer [Filtered] ${"N".repeat(46)}`;
    captureServiceRecordError(error, requestContext);

    expect(name).toHaveLength(64);
    expect(mockScope.setTag).toHaveBeenCalledWith("error_name", name);
    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ errorName: name });
  });

  it.each(["Failed to fetch", "Load failed"])("retains browser fetch detail %s", (detail) => {
    captureServiceRecordError(new TypeError(detail), requestContext);

    const event = getScopedEvent();
    expect(event.contexts.serviceRecord).toMatchObject({ errorDetail: detail });
    expect(Object.values(event.tags)).not.toContain(detail);
  });

  it.each([
    ["a JSON parse error", new Error("Unexpected token < in JSON at position 0 … 010-1234-5678"), requestContext],
    ["an Axios network error", createAxiosError({ code: "ERR_NETWORK", url: requestContext.path }), undefined],
    ["an HTTP 503 with a TypeError", new TypeError("Connection text private to the HTTP failure"), { ...requestContext, status: 503 }],
  ] as const)("withholds the message from %s", (_label, error, context) => {
    captureServiceRecordError(error, context);

    const event = getScopedEvent();
    expect(event.contexts.serviceRecord).toMatchObject({ errorDetail: null });
    expect(JSON.stringify(event)).not.toContain(error.message);
  });

  it("scrubs fetch detail before capture and preserves the new fields through beforeSend", () => {
    jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const linkToken = `efl_${"x".repeat(43)}`;
    const bearerToken = "fake-bearer-credential";
    const phone = "010-1234-5678";
    captureServiceRecordError(
      new TypeError(`Load failed /api/service-record/${linkToken}/link Bearer ${bearerToken} ${phone}`),
      requestContext,
    );

    const event = getScopedEvent();
    const diagnostics = {
      errorKind: "network",
      errorName: "TypeError",
      errorDetail: "Load failed /api/service-record/[Filtered]/link Bearer [Filtered] [Phone]",
      online: false,
      visibility: "hidden",
    };
    expect(event.tags.feature).toBe("service-records");
    expect(event.contexts.serviceRecord).toMatchObject(diagnostics);
    expect(String(event.contexts.serviceRecord?.errorDetail).length).toBeLessThanOrEqual(120);
    const sanitized = sanitizeSentryEvent(event);
    expect(sanitized.tags).toMatchObject({
      error_kind: "network",
      error_name: "TypeError",
      client_online: "false",
      page_visibility: "hidden",
    });
    expect(sanitized.contexts?.serviceRecord).toMatchObject(diagnostics);
    const serialized = JSON.stringify(sanitized);
    for (const secret of [linkToken, bearerToken, phone]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("limits an allowed detail to 120 characters", () => {
    captureServiceRecordError(new TypeError("x".repeat(121)), requestContext);

    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ errorDetail: "x".repeat(120) });
  });

  it.each([
    [false, "hidden"],
    [true, "visible"],
  ] as const)("reports browser state with online %s and visibility %s", (online, visibility) => {
    const readOnline = jest.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    const readVisibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
    captureServiceRecordError(new TypeError("Failed to fetch"), requestContext);

    expect(mockScope.setTag).toHaveBeenCalledWith("client_online", String(online));
    expect(mockScope.setTag).toHaveBeenCalledWith("page_visibility", visibility);
    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ online, visibility });
    expect(readOnline).toHaveBeenCalledTimes(1);
    expect(readVisibility).toHaveBeenCalledTimes(1);
  });

  it("keeps the warning, exception and fingerprint for a fetch failure", () => {
    const original = new TypeError("Failed to fetch");
    captureServiceRecordError(original, requestContext);

    const message = `Service-record context failed: GET ${requestContext.path} (network)`;
    expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
      name: "ServiceRecordError",
      message,
    }));
    const captured = mockCaptureException.mock.calls[0][0] as Error;
    expect(captured.stack?.split("\n")[0]).toBe(`ServiceRecordError: ${message}`);
    expect(mockScope.setLevel).toHaveBeenCalledWith("warning");
    expect(mockScope.setFingerprint).toHaveBeenCalledWith([
      "service-record", "context", "GET", requestContext.path, "network",
    ]);
  });

  it("flushes captured proxy failures before the serverless response finishes", async () => {
    await captureAndFlushServiceRecordError(createAxiosError({
      code: "ERR_NETWORK",
      url: "/service-record/context",
    }));
    await captureAndFlushServiceRecordError(createAxiosError({
      status: 401,
      url: "/service-record/context",
    }));

    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(mockFlush).toHaveBeenCalledWith(2_000);
  });

  it("does not replace the proxy failure when Sentry flush fails", async () => {
    mockFlush.mockRejectedValueOnce(new Error("Sentry unavailable"));

    await expect(captureAndFlushServiceRecordError(createAxiosError({
      code: "ERR_NETWORK",
      url: "/service-record/context",
    }))).resolves.toBeUndefined();
  });
});

describe("getServiceRecordOperation", () => {
  it.each([
    ["DELETE", "delete-session"],
    ["delete", "delete-session"],
    ["PUT", "save-session"],
    [undefined, "save-session"],
  ])("labels a session request with method %s as %s", (method, operation) => {
    expect(getServiceRecordOperation("/service-record/efl_secret/sessions/1", method)).toBe(operation);
  });

  it("keeps session submission labelled separately", () => {
    expect(getServiceRecordOperation("/service-record/efl_secret/sessions/1/submit", "POST")).toBe("submit-session");
  });

  it("labels token-page holiday calendar requests as holidays", () => {
    expect(getServiceRecordOperation("/holidays?year=2026")).toBe("holidays");
    expect(getServiceRecordOperation("/context")).toBe("context");
  });
});


describe("captureApiError", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFlush.mockResolvedValue(true);
  });

  it("preserves the raw service-record revision document retry path", () => {
    const path = "/api/admin/service-records/revisions/[Filtered]/documents/[Filtered]/retry";
    const error = createAxiosError({
      status: 503,
      method: "post",
      url: "/api/admin/service-records/revisions/123e4567-e89b-42d3-a456-426614174000/documents/223e4567-e89b-42d3-a456-426614174001/retry",
    });

    expect(captureApiError(error)).toBe(true);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
      name: "ServiceRecordError",
      message: `Service-record public-link failed: POST ${path} (503)`,
    }));
    expect(mockScope.setLevel).toHaveBeenCalledWith("error");
    expect(mockScope.setTag.mock.calls).toEqual([
      ["feature", "service-records"],
      ["app", "mobile"],
      ["runtime", "browser"],
      ["operation", "public-link"],
      ["handled", "true"],
      ["status_code", "503"],
      ["error_kind", "http"],
      ["error_name", "Error"],
      ["client_online", String(navigator.onLine)],
      ["page_visibility", document.visibilityState],
    ]);
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["service-record", "public-link", "POST", path, "503"]);
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", {
      method: "POST",
      path,
      operation: "public-link",
      status: 503,
      code: null,
      runtime: "browser",
      errorKind: "http",
      errorName: "Error",
      errorDetail: null,
      online: navigator.onLine,
      visibility: document.visibilityState,
    });
  });

  it("captures and deduplicates a 502 with a private-data-free path template", () => {
    const error = createAxiosError({ status: 502, url: "/api/clients/123?token=private" });
    expect(captureApiError(error)).toBe(true);
    expect(captureApiError(error)).toBe(false);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
      name: "ApiRequestError", message: "API request failed: GET /api/clients/:id (502)",
    }));
    expect(mockScope.setTag).toHaveBeenCalledWith("feature", "api");
    expect(mockScope.setTag).toHaveBeenCalledWith("app", "mobile");
    expect(mockScope.setTag).toHaveBeenCalledWith("runtime", "browser");
    expect(mockScope.setTag).toHaveBeenCalledWith("handled", "true");
    expect(mockScope.setTag).toHaveBeenCalledWith("status_code", "502");
    expect(mockScope.setLevel).toHaveBeenCalledWith("error");
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["api-error", "GET", "/api/clients/:id", "502"]);
    expect(mockScope.setContext).toHaveBeenCalledWith("api", {
      method: "GET", path: "/api/clients/:id", status: 502, code: null, runtime: "browser",
    });
  });

  it("templates opaque document identifiers in both fingerprint and context", () => {
    captureApiError(createAxiosError({ status: 500, url: "/api/eformsign/documents/a1b2c3d4e5f6a7b8c9d0/supersede" }));
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["api-error", "GET", "/api/eformsign/documents/:id/supersede", "500"]);
    expect(mockScope.setContext).toHaveBeenCalledWith("api", expect.objectContaining({ path: "/api/eformsign/documents/:id/supersede" }));
  });

  it("captures network failures as warnings", () => {
    expect(captureApiError(createAxiosError({ code: "ERR_NETWORK" }))).toBe(true);
    expect(mockScope.setLevel).toHaveBeenCalledWith("warning");
    expect(mockScope.setTag).toHaveBeenCalledWith("status_code", "network");
  });

  it("skips expected responses, cancellation, and non-Axios errors", () => {
    for (const error of [createAxiosError({ status: 404 }), createAxiosError({ code: "ERR_CANCELED" }), new Error("render failed"), null]) {
      expect(captureApiError(error)).toBe(false);
    }
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("delegates service-record capture before marking the error as reported", () => {
    const error = createAxiosError({ status: 503, method: "post", url: "/service-record/efl_secret/sessions/1/submit" });
    expect(captureApiError(error)).toBe(true);
    expect(captureServiceRecordError(error)).toBe(false);
    expect(captureApiError(error)).toBe(false);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
      name: "ServiceRecordError",
      message: "Service-record submit-session failed: POST /service-record/[Filtered]/sessions/[Filtered]/submit (503)",
    }));
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["service-record", "submit-session", "POST", "/service-record/[Filtered]/sessions/[Filtered]/submit", "503"]);
    expect(mockScope.setTag).toHaveBeenCalledWith("feature", "service-records");
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", {
      operation: "submit-session", method: "POST", path: "/service-record/[Filtered]/sessions/[Filtered]/submit", status: 503, code: null, runtime: "browser",
      errorKind: "http", errorName: "Error", errorDetail: null, online: navigator.onLine, visibility: document.visibilityState,
    });
  });

  it("uses the URL sanitizer before templating and never includes request or response bodies", () => {
    const error = Object.assign(createAxiosError({ status: 500, url: "https://api.example.com/api/receipt/efr_SECRET/image?token=hidden" }), {
      request: { data: "private body" }, response: { status: 500, data: { name: "private name" } },
    });
    captureApiError(error);
    expect(mockScope.setContext).toHaveBeenCalledWith("api", expect.objectContaining({ path: "/api/receipt/[Filtered]/image" }));
    const captured = JSON.stringify([mockScope.setContext.mock.calls, mockScope.setTag.mock.calls, mockScope.setFingerprint.mock.calls, mockCaptureException.mock.calls[0][0].message]);
    expect(captured).not.toMatch(/efr_SECRET|hidden|private body|private name/);
  });

  it("flushes only captured errors and tolerates flush failures", async () => {
    mockFlush.mockRejectedValueOnce(new Error("Sentry unavailable"));
    const error = createAxiosError({ status: 502 });
    await expect(captureAndFlushApiError(error)).resolves.toBeUndefined();
    await captureAndFlushApiError(error);
    await captureAndFlushApiError(createAxiosError({ status: 404 }));
    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(mockFlush).toHaveBeenCalledWith(2_000);
  });
});


describe("API document path templates and opaque id bounds", () => {
  beforeEach(() => jest.clearAllMocks());

  it("preserves the real service-record capture output", () => {
    const path = "/api/service-record/[Filtered]/header";
    captureApiError(createAxiosError({
      status: 502, method: "post", url: "/api/service-record/qa-access-token/header",
    }));

    expect(mockScope.setTag).toHaveBeenCalledWith("feature", "service-records");
    expect(mockScope.setTag).toHaveBeenCalledWith("operation", "save-header");
    expect(mockScope.setContext).toHaveBeenCalledWith("serviceRecord", {
      method: "POST", path, operation: "save-header", status: 502, code: null, runtime: "browser",
      errorKind: "http", errorName: "Error", errorDetail: null, online: navigator.onLine, visibility: document.visibilityState,
    });
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["service-record", "save-header", "POST", path, "502"]);
    expect(mockCaptureException).toHaveBeenCalledWith(expect.objectContaining({
      name: "ServiceRecordError", message: `Service-record save-header failed: POST ${path} (502)`,
    }));
  });

  it.each(["completed", "status-counts"])("preserves the complete %s collection endpoint", (collection) => {
    const path = `/api/documents/${collection}`;
    captureApiError(createAxiosError({ status: 502, url: path }));
    expect(mockScope.setContext).toHaveBeenCalledWith("api", expect.objectContaining({ path }));
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["api-error", "GET", path, "502"]);
  });

  it.each(["opaque-service-record-secret", "opaque-service_records-secret"])("templates document id %s before feature classification", (id) => {
    const subroute = "void";
    const path = `/api/documents/:id/${subroute}`;
    const error = createAxiosError({ status: 502, url: `/api/documents/${id}/${subroute}` });
    error.stack = "Error: Request failed\n    at request (api-client.ts:1:1)";
    captureApiError(error);

    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["api-error", "GET", path, "502"]);
    expect(mockScope.setContext).toHaveBeenCalledWith("api", expect.objectContaining({ path }));
    expect(mockScope.setTag).toHaveBeenCalledWith("feature", "api");
    const captured = mockCaptureException.mock.calls[0][0] as Error;
    expect(JSON.stringify([
      mockScope.setContext.mock.calls, mockScope.setTag.mock.calls,
      mockScope.setFingerprint.mock.calls, captured.message, captured.stack,
    ])).not.toContain(id);
  });

  it.each([
    ["/api/documents/abcdefghijklmnop/void", "/api/documents/:id/void"],
    ["/api/documents/completed/supersede", "/api/documents/:id/supersede"],
    ["/api/documents/status-counts/void", "/api/documents/:id/void"],
    ["/eformsign/documents/completed", "/eformsign/documents/completed"],
    ["/api/eformsign/documents/status-counts", "/api/eformsign/documents/status-counts"],
    ["/documents/upload", "/documents/upload"],
    ["/documents/capabilities", "/documents/capabilities"],
    ["/other/documents/completed", "/other/documents/:id"],
    ["/eformsign/documents/letters/download_files", "/eformsign/documents/:id/download_files"],
    ["/documents/file/download", "/documents/:id/download"],
    ...["completed", "in-progress", "status-counts", "rejected", "expired", "upload", "capabilities"].map((route) => [`/api/documents/${route}`, `/api/documents/${route}`]),
    ["/api/clients/123", "/api/clients/:id"],
    ["/api/eformsign/documents/a1b2c3d4e5f6a7b8c9d0/supersede", "/api/eformsign/documents/:id/supersede"],
    ["/api/clients/abcdefghijklmn1", "/api/clients/abcdefghijklmn1"],
    ["/api/clients/abcdefghijklmno1", "/api/clients/:id"],
  ])("templates %s as %s", (url, path) => {
    captureApiError(createAxiosError({ status: 500, url }));
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(["api-error", "GET", path, "500"]);
    expect(mockScope.setContext).toHaveBeenCalledWith("api", expect.objectContaining({ path }));
  });
});


describe("captureSessionRefreshNetworkError", () => {
  beforeEach(() => jest.clearAllMocks());

  it("deduplicates a shared refresh network failure without forwarding its raw details", () => {
    const failure = new TypeError("https://private.example/refresh?token=private-fixture");
    expect(captureSessionRefreshNetworkError(failure)).toBe(true);
    expect(captureSessionRefreshNetworkError(failure)).toBe(false);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    const captured = mockCaptureException.mock.calls[0][0] as Error;
    expect(captured).not.toBe(failure);
    expect(captured.name).toBe("ApiRequestError");
    expect(captured.message).toBe("API request failed: POST /api/auth/refresh (network)");
    expect(captured.stack).not.toContain("private-fixture");
  });

  it("ignores non-network refresh outcomes", () => {
    const httpFailure = Object.assign(new Error("Application session refresh failed"), {
      name: "ApplicationSessionRefreshError", status: 401,
    });
    for (const failure of [httpFailure, new Error("Unexpected failure"), null]) {
      expect(captureSessionRefreshNetworkError(failure)).toBe(false);
    }
    expect(mockCaptureException).not.toHaveBeenCalled();
  });
});
