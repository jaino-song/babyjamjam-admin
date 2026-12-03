const mockScope = {
  setLevel: jest.fn(),
  setTag: jest.fn<void, [string, string]>(),
  setContext: jest.fn<void, [string, Record<string, unknown>]>(),
  setFingerprint: jest.fn(),
};
const mockCaptureException = jest.fn();
const mockFlush = jest.fn().mockResolvedValue(true);
const mockWithScope = jest.fn((callback: (scope: typeof mockScope) => void) => callback(mockScope));

jest.mock("@sentry/nextjs", () => ({
  withScope: (callback: (scope: typeof mockScope) => void) => mockWithScope(callback),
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
  captureServiceRecordUnreadableBody,
  getServiceRecordOperation,
} from "./capture-service-record-error";
import { sanitizeSentryEvent } from "./sentry-config";

const requestContext = {
  operation: "context",
  method: "GET",
  path: "/api/service-record/[Filtered]/context",
} as const;

const fakeCredential = "efa_FAKEFAKEFAKEFAKEFAKE0123456789";
const fakeName = "홍길동";
const fakeFrameUrl = "https://x.example/a";
const multilineMessage = `Failed to fetch\nfor ${fakeName} ${fakeCredential} ${fakeFrameUrl}`;

function throwingRead(): never {
  throw new Error("Diagnostic read failed");
}

function getCapturedError(): Error {
  expect(mockCaptureException).toHaveBeenCalledTimes(1);
  return mockCaptureException.mock.calls[0][0] as Error;
}

function expectGeneratedStack(error: Error) {
  expect(error.stack?.split("\n")[0]).toBe(error.toString());
  expect(error.stack).toContain("at captureServiceRecordError (");
}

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

describe("service-record HTTP admission", () => {
  beforeEach(() => jest.clearAllMocks());

  const entries = [
    ["captureServiceRecordError with a context status", (status: number) =>
      captureServiceRecordError(new Error("Request failed"), { ...requestContext, status })],
    ["captureServiceRecordError with an Axios response", (status: number) =>
      captureServiceRecordError(createAxiosError({ status, url: requestContext.path }))],
    ["captureServiceRecordResponseError", (status: number) =>
      captureServiceRecordResponseError({ status }, requestContext)],
    ["captureApiError on a service-record path", (status: number) =>
      captureApiError(createAxiosError({ status, url: requestContext.path }))],
  ] as const;

  describe.each(entries)("%s", (_entry, capture) => {
    it("reports a 408 as an HTTP warning", () => {
      capture(408);

      expect(getCapturedError().message).toBe(
        `Service-record context failed: GET ${requestContext.path} (408)`,
      );
      expect(mockScope.setLevel).toHaveBeenCalledWith("warning");
      expect(getScopedEvent().tags).toMatchObject({ status_code: "408", error_kind: "http" });
      expect(mockScope.setFingerprint).toHaveBeenCalledWith(
        ["service-record", "context", "GET", requestContext.path, "408"],
      );
    });

    it.each([400, 401, 404, 409, 429])("does not report HTTP %i", (status) => {
      capture(status);
      expect(mockCaptureException).not.toHaveBeenCalled();
    });
  });

  it("does not report a 408 on an unrelated API path", () => {
    expect(captureApiError(createAxiosError({ status: 408, url: "/api/clients/1" }))).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
  });
});

describe("service-record status labels", () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ["an empty context status", () => captureServiceRecordError(new Error("Request failed"), {
      ...requestContext, status: "" as unknown as number,
    })],
    ["a null Axios response status", () => captureServiceRecordError({
      isAxiosError: true,
      response: { status: null },
      config: { method: "get", url: "/api/service-record/fake/context" },
    })],
  ] as const)("uses network in the tag, message and fingerprint for %s", (_label, capture) => {
    expect(capture()).toBe(true);
    expect(getScopedEvent().tags.status_code).toBe("network");
    expect(getCapturedError().message).toMatch(/\(network\)$/);
    expect(mockScope.setFingerprint.mock.calls[0][0].at(-1)).toBe("network");
  });
});

describe("captureServiceRecordUnreadableBody", () => {
  beforeEach(() => jest.clearAllMocks());

  it("reports only fixed parse diagnostics without accessing the response body", () => {
    const getJson = jest.fn(() => jest.fn());
    const getBody = jest.fn(throwingRead);
    const response = {
      status: 200,
      get json() { return getJson(); },
      get body() { return getBody(); },
    };

    captureServiceRecordUnreadableBody(response, requestContext);

    expect(getJson).not.toHaveBeenCalled();
    expect(getBody).not.toHaveBeenCalled();
    expect(getCapturedError()).toMatchObject({
      name: "ServiceRecordError",
      message: `Service-record context failed: GET ${requestContext.path} (unreadable-body)`,
    });
    expect(mockScope.setLevel).toHaveBeenCalledWith("warning");
    expect(getScopedEvent()).toEqual({
      tags: {
        feature: "service-records", app: "mobile", runtime: "browser", operation: "context",
        handled: "true", status_code: "200", error_kind: "parse", error_name: "unknown",
        client_online: String(navigator.onLine), page_visibility: document.visibilityState,
      },
      contexts: {
        serviceRecord: {
          ...requestContext, status: 200, code: "BODY_UNREADABLE", runtime: "browser",
          errorKind: "parse", errorName: "unknown", errorDetail: null,
          online: navigator.onLine, visibility: document.visibilityState,
        },
      },
    });
    expect(mockScope.setFingerprint).toHaveBeenCalledWith(
      ["service-record", "context", "GET", requestContext.path, "unreadable-body"],
    );
  });

  it("does not throw when Sentry capture fails", () => {
    mockCaptureException.mockImplementationOnce(throwingRead);
    expect(() => captureServiceRecordUnreadableBody({ status: 200 }, requestContext)).not.toThrow();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });
});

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

  it("captures a resolved 503 but ignores a resolved 401", () => {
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

  it("replaces a long unlisted name instead of forwarding a sanitized prefix", () => {
    const error = Object.assign(new Error("failed"), { name: `Bearer fake-name-credential ${"N".repeat(70)}` });
    captureServiceRecordError(error, requestContext);

    expect(mockScope.setTag).toHaveBeenCalledWith("error_name", "other");
    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ errorName: "other" });
  });

  it.each([
    "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError",
    "AggregateError", "DOMException", "AbortError", "TimeoutError", "NetworkError", "SecurityError",
    "NotAllowedError", "InvalidStateError", "NotSupportedError", "QuotaExceededError", "DataCloneError",
    "ChunkLoadError", "AxiosError", "CanceledError",
  ])("retains the listed name %s in both diagnostic fields", (name) => {
    expect(captureServiceRecordError({ name }, requestContext)).toBe(true);
    const event = getScopedEvent();
    expect(event.tags.error_name).toBe(name);
    expect(event.contexts.serviceRecord?.errorName).toBe(name);
  });

  it.each([fakeCredential, fakeName, "010 1234 5678", "typeerror", " Error"])(
    "rejects the unlisted name %j in both diagnostic fields", (name) => {
      expect(captureServiceRecordError({ name }, requestContext)).toBe(true);
      const event = getScopedEvent();
      expect(event.tags.error_name).toBe("other");
      expect(event.contexts.serviceRecord?.errorName).toBe("other");
      expect(JSON.stringify(event)).not.toContain(name);
    },
  );

  it.each([{}, { name: 42 }, { name: "" }, 42])("uses unknown for a missing or unusable name on %j", (error) => {
    expect(captureServiceRecordError(error, requestContext)).toBe(true);
    const event = getScopedEvent();
    expect(event.tags.error_name).toBe("unknown");
    expect(event.contexts.serviceRecord?.errorName).toBe("unknown");
  });

  it.each([
    "Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "fetch failed",
    "Network request failed", "The network connection was lost.", "The Internet connection appears to be offline.",
    "The request timed out.", "cancelled", "The operation was aborted.", "The operation was aborted. ",
    "The operation was aborted due to timeout", "This operation was aborted", "The user aborted a request.",
    "signal is aborted without reason", "Fetch is aborted", "The operation timed out.", "signal timed out",
  ])("retains browser fetch detail %s", (detail) => {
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

  it("replaces unlisted fetch detail and preserves diagnostic fields through beforeSend", () => {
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
      errorDetail: "unrecognized",
      online: false,
      visibility: "hidden",
    };
    expect(event.tags.feature).toBe("service-records");
    expect(event.contexts.serviceRecord).toMatchObject(diagnostics);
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
      expect(JSON.stringify(event)).not.toContain(secret);
      expect(serialized).not.toContain(secret);
    }
  });

  it("replaces a 121-character unlisted detail instead of truncating it", () => {
    captureServiceRecordError(new TypeError("x".repeat(121)), requestContext);

    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ errorDetail: "unrecognized" });
  });

  it("does not send names, phone numbers or bare credentials in unlisted fetch detail", () => {
    const fakePhone = "+82 10 1234 5678";
    const error = new TypeError(`Load failed for ${fakeName} ${fakePhone} ${fakeCredential}`);
    expect(captureServiceRecordError(error, requestContext)).toBe(true);
    const event = getScopedEvent();
    const sanitized = sanitizeSentryEvent(event);
    expect(event.contexts.serviceRecord?.errorDetail).toBe("unrecognized");
    expect(sanitized.contexts?.serviceRecord?.errorDetail).toBe("unrecognized");
    for (const value of [fakeName, fakePhone, fakeCredential]) {
      expect(JSON.stringify(event)).not.toContain(value);
      expect(JSON.stringify(sanitized)).not.toContain(value);
    }
  });

  it.each(["Failed to fetch ", "failed to fetch"])("rejects the near-match detail %j", (message) => {
    captureServiceRecordError(new TypeError(message), requestContext);
    expect(getScopedEvent().contexts.serviceRecord?.errorDetail).toBe("unrecognized");
  });

  it.each([
    ["AbortError", "The operation was aborted.", "abort"],
    ["TimeoutError", "The operation timed out.", "timeout"],
  ])("keeps listed detail for a non-Axios %s", (name, message, kind) => {
    expect(captureServiceRecordError({ name, message }, requestContext)).toBe(true);
    expect(getScopedEvent().contexts.serviceRecord).toMatchObject({ errorKind: kind, errorDetail: message });
  });

  it.each([undefined, "", 42])("withholds unusable detail %j on a network error", (message) => {
    const error = Object.assign(new TypeError(), { message });
    captureServiceRecordError(error, requestContext);
    expect(getScopedEvent().contexts.serviceRecord?.errorDetail).toBeNull();
  });

  it.each([
    ["ERR_NETWORK", "ERR_NETWORK"],
    ["E1", "E1"],
    ["E".repeat(40), "E".repeat(40)],
    [fakeCredential, null],
    ["err_network", null],
    ["E", null],
    ["E".repeat(41), null],
  ] as const)("reports the service-record Axios code %j as %j", (code, expected) => {
    expect(captureServiceRecordError(createAxiosError({ code, url: requestContext.path }))).toBe(true);
    expect(getScopedEvent().contexts.serviceRecord?.code).toBe(expected);
  });

  it.each([[fakeName, null], ["ERR_BAD_RESPONSE", "ERR_BAD_RESPONSE"]] as const)(
    "validates context code %j without falling back to the Axios code", (code, expected) => {
      expect(captureServiceRecordError(createAxiosError({ code: "ERR_NETWORK" }), { ...requestContext, code })).toBe(true);
      expect(getScopedEvent().contexts.serviceRecord?.code).toBe(expected);
    },
  );

  it("does not coerce a non-string service-record code", () => {
    const error = Object.assign(createAxiosError({ url: requestContext.path }), { code: ["ERR_NETWORK"] });
    expect(captureServiceRecordError(error)).toBe(true);
    expect(getScopedEvent().contexts.serviceRecord?.code).toBeNull();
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

  it.each([
    ["name", () => ({ get name() { return throwingRead(); } }), { errorName: "unknown" }],
    ["message", () => Object.defineProperty(new TypeError(), "message", { get: throwingRead }), {
      errorKind: "network", errorDetail: null,
    }],
    ["stack", () => Object.defineProperty(new Error(), "stack", { get: throwingRead }), {}],
    ["isAxiosError", () => Object.defineProperty(new TypeError("Failed to fetch"), "isAxiosError", { get: throwingRead }), {
      errorKind: "network", errorDetail: "Failed to fetch",
    }],
  ] as const)("captures once when the %s getter throws", (property, createError, diagnostics) => {
    expect(captureServiceRecordError(createError(), requestContext)).toBe(true);
    const captured = getCapturedError();
    const event = getScopedEvent();
    expect(event.contexts.serviceRecord).toMatchObject(diagnostics);
    expect(event.tags.error_name).toBe(event.contexts.serviceRecord?.errorName);
    if (property === "stack") expectGeneratedStack(captured);
  });

  it("returns false on a Sentry capture throw and keeps the dedupe entry", () => {
    mockCaptureException.mockImplementationOnce(throwingRead);
    const error = new Error("failed");
    expect(captureServiceRecordError(error, requestContext)).toBe(false);
    expect(captureServiceRecordError(error, requestContext)).toBe(false);
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  it("returns quietly when Sentry capture throws for a 503 response", () => {
    mockCaptureException.mockImplementationOnce(throwingRead);
    expect(() => captureServiceRecordResponseError({ status: 503 }, requestContext)).not.toThrow();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
  });

  it("returns quietly when reading the response status or context throws", () => {
    expect(() => captureServiceRecordResponseError({ get status() { return throwingRead(); } }, requestContext)).not.toThrow();
    expect(() => captureServiceRecordResponseError({ status: 503 }, {
      ...requestContext, get path() { return throwingRead(); },
    })).not.toThrow();
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("resolves without flushing when Sentry capture throws", async () => {
    mockCaptureException.mockImplementationOnce(throwingRead);
    await expect(captureAndFlushServiceRecordError(createAxiosError({ url: requestContext.path }))).resolves.toBeUndefined();
    expect(mockCaptureException).toHaveBeenCalledTimes(1);
    expect(mockFlush).not.toHaveBeenCalled();
  });

  it("returns false when a browser diagnostic getter throws", () => {
    jest.spyOn(navigator, "onLine", "get").mockImplementationOnce(throwingRead);
    expect(captureServiceRecordError(new TypeError("Failed to fetch"), requestContext)).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("strips the full multiline V8 message and keeps the original frame lines", () => {
    const original = new TypeError(multilineMessage);
    const originalFrames = original.stack?.split("\n").slice(2) ?? [];
    expect(originalFrames.length).toBeGreaterThan(0);

    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    const capturedLines = captured.stack?.split("\n") ?? [];
    expect(capturedLines[0]).toBe(captured.toString());
    expect(capturedLines).toContain(originalFrames[0]);
    expect(captured.stack).not.toContain(fakeName);
    expect(captured.stack).not.toContain(fakeCredential);
    expect(captured.stack).not.toContain(fakeFrameUrl);
  });

  it("strips the full multiline V8 name from the borrowed stack", () => {
    const original = Object.assign(new Error("failed"), { name: `CustomError\n${fakeName} ${fakeFrameUrl}` });
    const originalFrame = original.stack?.split("\n")[2];
    expect(originalFrame).toMatch(/^ {4}at \S/);

    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expect(captured.stack?.split("\n")).toContain(originalFrame);
    expect(captured.stack).not.toContain("CustomError");
    expect(captured.stack).not.toContain(fakeName);
    expect(captured.stack).not.toContain(fakeFrameUrl);
  });

  it("keeps the generated stack if the V8 header no longer matches", () => {
    const original = new Error(`old ${fakeName} ${fakeFrameUrl}`);
    expect(original.stack).toContain(`old ${fakeName} ${fakeFrameUrl}`);
    original.message = "changed";

    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expectGeneratedStack(captured);
    expect(captured.stack).not.toContain(fakeName);
    expect(captured.stack).not.toContain(fakeFrameUrl);
  });

  it("rejects non-frame lines after a V8 header shortened to a prefix of the cached message", () => {
    const original = new TypeError(multilineMessage);
    expect(original.stack).toContain(multilineMessage);
    original.message = "Failed to fetch";

    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expectGeneratedStack(captured);
    expect(captured.stack).not.toContain(fakeName);
    expect(captured.stack).not.toContain(fakeCredential);
    expect(captured.stack).not.toContain(fakeFrameUrl);
  });

  it("borrows the original V8 frames for a single-line fetch message", () => {
    const original = new TypeError("Failed to fetch");
    const originalFrames = original.stack?.split("\n").slice(1) ?? [];
    expect(originalFrames.length).toBeGreaterThan(0);

    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expect(captured.stack?.split("\n")).toEqual([captured.toString(), ...originalFrames]);
  });

  it("borrows V8 frames with a name-only header for an empty message", () => {
    const frame = "    at request (https://app.example/main.js:1:1)";
    const original = Object.assign(new TypeError(""), { stack: `TypeError\n${frame}` });
    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expect(captured.stack?.split("\n")).toEqual([captured.toString(), frame]);
  });

  it.each([
    ["Gecko", "promise callback*load@https://app.example/_next/chunk.js:10:5", "async*render@https://app.example/_next/chunk.js:20:5"],
    ["Gecko chained async markers", "async*setTimeout handler*load@https://app.example/_next/chunk.js:10:5", "promise callback*async*render@https://app.example/_next/chunk.js:20:5"],
    ["WebKit", "render@https://app.example/_next/chunk.js:10:5", "global code@https://app.example/_next/main.js:1:1"],
    ["WebKit code labels", "module code@https://app.example/_next/chunk.js:10:5", "eval code@https://app.example/_next/main.js:1:1"],
  ])("borrows both header-less %s frames", (_engine, first, second) => {
    const original = Object.defineProperty(new Error(), "stack", { value: `${first}\n${second}` });
    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expect(captured.stack?.split("\n")).toEqual([captured.toString(), first, second]);
  });

  it("rejects a header-less stack with whitespace inside a candidate frame", () => {
    const first = "render@https://app.example/_next/chunk.js:10:5";
    const original = Object.defineProperty(new Error(), "stack", { value: `${first}\nfor ${fakeName} ${fakeFrameUrl}:1:1` });
    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expectGeneratedStack(captured);
    expect(captured.stack).not.toContain(first);
    expect(captured.stack).not.toContain(fakeName);
    expect(captured.stack).not.toContain(fakeFrameUrl);
  });

  it.each([undefined, 42, "", "Error"])("keeps the generated stack for unusable stack %j", (stack) => {
    const original = Object.defineProperty(new Error(), "stack", { value: stack });
    captureServiceRecordError(original, requestContext);
    expectGeneratedStack(getCapturedError());
  });

  it("still sanitizes borrowed frame lines", () => {
    const frame = "    at request (https://app.example/api/service-record/efl_fake-fixture/link:1:1)";
    const original = Object.assign(new Error(), { stack: `Error\n${frame}` });
    captureServiceRecordError(original, requestContext);
    const captured = getCapturedError();
    expect(captured.stack).toContain("    at request (https://app.example/api/service-record/[Filtered]/link:1:1)");
    expect(captured.stack).not.toContain("efl_fake-fixture");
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

  it.each([["ERR_BAD_RESPONSE", "ERR_BAD_RESPONSE"], [`${fakeCredential} ${fakeName}`, null]] as const)(
    "reports the API code %j as %j on a 502", (code, expected) => {
      expect(captureApiError(createAxiosError({ status: 502, url: "/api/clients/1", code }))).toBe(true);
      expect(getScopedEvent().contexts.api?.code).toBe(expected);
    },
  );

  it("treats a throwing isAxiosError getter as non-Axios", () => {
    expect(captureApiError({ get isAxiosError() { return throwingRead(); } })).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

  it("returns quietly for a throwing config getter and retries errors not yet recorded", async () => {
    const getConfig = jest.fn(throwingRead);
    const error = Object.defineProperty(createAxiosError({}), "config", { get: getConfig });
    expect(captureApiError(error)).toBe(false);
    expect(captureServiceRecordError(error)).toBe(false);
    await expect(captureAndFlushApiError(error)).resolves.toBeUndefined();
    expect(getConfig).toHaveBeenCalledTimes(3);
    expect(mockCaptureException).not.toHaveBeenCalled();
    expect(mockFlush).not.toHaveBeenCalled();
  });

  it("returns false when entering a Sentry scope throws", () => {
    mockWithScope.mockImplementationOnce(throwingRead);
    expect(captureApiError(createAxiosError({ status: 502 }))).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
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

  it("returns false when the instanceof check throws", () => {
    const failure = new Proxy(new TypeError(), { getPrototypeOf: throwingRead });
    expect(captureSessionRefreshNetworkError(failure)).toBe(false);
    expect(mockCaptureException).not.toHaveBeenCalled();
  });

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
