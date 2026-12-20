import * as Sentry from "@sentry/nextjs";
import type { AxiosError } from "axios";

import { isTransientReadStatus } from "../service-records/transient-read";
import {
  isServiceRecordSentrySignal,
  sanitizeSentryText,
  sanitizeSentryUrl,
  SERVICE_RECORD_SENTRY_FEATURE,
  SERVICE_RECORD_SENTRY_TAG,
} from "./sentry-config";

export type ServiceRecordOperation =
  | "public-link"
  | "verify"
  | "context"
  | "holidays"
  | "save-header"
  | "save-session"
  | "delete-session"
  | "submit-session"
  | "finalize"
  | "render";

const API_AXIOS_DIAGNOSTICS = Symbol("apiAxiosDiagnostics");

interface ServiceRecordDiagnostics {
  isAxiosError: boolean;
  code: unknown;
  response: AxiosError["response"];
  status: number | undefined;
  method: string;
  rawPath: string;
}

interface ServiceRecordErrorContext {
  operation: ServiceRecordOperation;
  method?: string;
  path?: string;
  status?: number;
  code?: string;
  [API_AXIOS_DIAGNOSTICS]?: ServiceRecordDiagnostics;
}

type ServiceRecordErrorKind = "http" | "other" | "abort" | "timeout" | "network" | "parse";

interface ServiceRecordEventDetails {
  operation: ServiceRecordOperation;
  method: string;
  path: string;
  status: number | undefined;
  statusLabel: string;
  statusTag: string;
  code: string | null;
  errorKind: ServiceRecordErrorKind;
  errorName: string;
  errorDetail: string | null;
}

const reportedErrors = new WeakSet<object>();
const ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError",
  "AggregateError", "DOMException", "AbortError", "TimeoutError", "NetworkError", "SecurityError",
  "NotAllowedError", "InvalidStateError", "NotSupportedError", "QuotaExceededError", "DataCloneError",
  "ChunkLoadError", "AxiosError", "CanceledError",
]);
const ERROR_DETAILS = new Set([
  "Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "fetch failed",
  "Network request failed", "The network connection was lost.", "The Internet connection appears to be offline.",
  "The request timed out.", "cancelled", "The operation was aborted.", "The operation was aborted. ",
  "The operation was aborted due to timeout", "This operation was aborted", "The user aborted a request.",
  "signal is aborted without reason", "Fetch is aborted", "The operation timed out.", "signal timed out",
]);
const MIN_OPAQUE_ID_LENGTH = 16;
// Literal collection operations found in document BFF routes and API callers.
const DOCUMENT_COLLECTION_ROUTES = new Set([
  ...["completed", "in-progress", "status-counts", "rejected", "expired", "upload", "capabilities"]
    .map((route) => `/api/documents/${route}`),
  ...["completed", "in-progress", "status-counts", "rejected", "expired"]
    .flatMap((route) => [`/api/eformsign/documents/${route}`, `/eformsign/documents/${route}`]),
  "/documents/upload", "/documents/capabilities",
]);

function templateDocumentPath(path: string): string {
  if (DOCUMENT_COLLECTION_ROUTES.has(path)) return path;

  return path.split("/").map((segment, index, segments) => (
    segments[index - 1] === "documents" && segment
      ? ":id"
      : segment
  )).join("/");
}

function readDiagnostic(read: () => unknown): unknown {
  try {
    return read();
  } catch {
    // Treat a throwing diagnostic getter as missing without dropping the event.
    return undefined;
  }
}

function isAxiosErrorLike(error: unknown): error is AxiosError {
  return readDiagnostic(() => (
    typeof error === "object" && error !== null && "isAxiosError" in error
      ? error.isAxiosError
      : undefined
  )) === true;
}

function getReportableErrorCode(code: unknown): string | null {
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? code : null;
}

function getRequestPath(url: string | undefined): string {
  if (!url) return "unknown";

  try {
    return new URL(url, "https://api.local").pathname;
  } catch {
    return url.split(/[?#]/, 1)[0] || "unknown";
  }
}

function readAxiosResponse(axiosError: AxiosError | null) {
  const response = readDiagnostic(() => axiosError?.response) as AxiosError["response"];
  const status = readDiagnostic(() => response?.status);
  // An unreadable or unusable status is equivalent to no response.
  return typeof status === "number" ? { status, response } : { status: undefined, response: undefined };
}

function readAxiosRequestMethod(config: AxiosError["config"]): string {
  const method = readDiagnostic(() => config?.method);
  return typeof method === "string" && /^[A-Za-z]{1,10}$/.test(method)
    ? method.toUpperCase()
    : "UNKNOWN";
}

function readAxiosRequestPath(config: AxiosError["config"]): string {
  const url = readDiagnostic(() => config?.url);
  return getRequestPath(typeof url === "string" ? url : undefined);
}

export function getServiceRecordOperation(path: string, method?: string): ServiceRecordOperation {
  if (path.includes("/verify")) return "verify";
  if (path.includes("/context")) return "context";
  if (path.includes("/holidays")) return "holidays";
  if (path.includes("/header")) return "save-header";
  if (path.includes("/finalize")) return "finalize";
  if (path.includes("/sessions/") && path.includes("/submit")) return "submit-session";
  if (path.includes("/sessions/")) {
    return method?.toUpperCase() === "DELETE" ? "delete-session" : "save-session";
  }
  return "public-link";
}

function getServiceRecordErrorKind(
  error: unknown,
  name: unknown,
  status: number | undefined,
  method: string,
  axiosError: AxiosError | null,
): ServiceRecordErrorKind {
  if (typeof status === "number") return "http";
  // Render errors can also be TypeErrors, but are not request failures.
  if (method === "RENDER") return "other";
  if (name === "AbortError") return "abort";
  if (name === "TimeoutError") return "timeout";
  const code = readDiagnostic(() => axiosError?.code);
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "timeout";
  if (
    readDiagnostic(() => error instanceof TypeError) === true
    || (axiosError && !readDiagnostic(() => axiosError.response))
  ) return "network";
  return "other";
}

function captureServiceRecordEvent(capturedError: Error, {
  operation, method, path, status, statusLabel, statusTag, code, errorKind, errorName, errorDetail,
}: ServiceRecordEventDetails): void {
  const browserState = typeof window === "undefined"
    ? null
    : { online: navigator.onLine, visibility: document.visibilityState };
  const runtime = browserState ? "browser" : "server";

  Sentry.withScope((scope) => {
    scope.setLevel(status && status >= 500 ? "error" : "warning");
    scope.setTag(SERVICE_RECORD_SENTRY_TAG, SERVICE_RECORD_SENTRY_FEATURE);
    scope.setTag("app", "mobile");
    scope.setTag("runtime", runtime);
    scope.setTag("operation", operation);
    scope.setTag("handled", "true");
    scope.setTag("status_code", statusTag);
    scope.setTag("error_kind", errorKind);
    scope.setTag("error_name", errorName);
    if (browserState) {
      scope.setTag("client_online", String(browserState.online));
      scope.setTag("page_visibility", browserState.visibility);
    }
    scope.setContext("serviceRecord", {
      operation,
      method,
      path,
      status: status ?? null,
      code,
      runtime,
      errorKind,
      errorName,
      errorDetail,
      online: browserState?.online ?? null,
      visibility: browserState?.visibility ?? null,
    });
    if (method !== "RENDER") {
      scope.setFingerprint(["service-record", operation, method, path, statusLabel]);
    }
    Sentry.captureException(capturedError);
  });
}

export function captureServiceRecordError(
  error: unknown,
  context?: ServiceRecordErrorContext,
): boolean {
  try {
    if (typeof error === "object" && error !== null && reportedErrors.has(error)) return false;

    const diagnostics = context?.[API_AXIOS_DIAGNOSTICS] ?? readServiceRecordDiagnostics(error, context);
    if (!diagnostics) return false;

    // Keep only the new error's own frames. Cached exception text can look like a frame.
    const details = getServiceRecordErrorDetails(error, context, diagnostics);
    const capturedError = new Error(getServiceRecordErrorMessage(details));
    capturedError.name = "ServiceRecordError";
    captureServiceRecordEvent(capturedError, details);
    return true;
  } catch {
    return false;
  }
}

function readServiceRecordDiagnostics(
  error: unknown,
  context: ServiceRecordErrorContext | undefined,
): ServiceRecordDiagnostics | null {
  const axiosError = isAxiosErrorLike(error) ? error : null;
  const code = readDiagnostic(() => axiosError?.code);
  if (code === "ERR_CANCELED") return null;

  const contextStatus = context?.status;
  const { status, response } = contextStatus == null
    ? readAxiosResponse(axiosError)
    : { status: contextStatus, response: undefined };
  if (typeof status === "number" && !isTransientReadStatus(status)) return null;

  const contextMethod = context?.method;
  const contextPath = context?.path;
  const config = contextMethod == null || contextPath == null
    ? readDiagnostic(() => axiosError?.config) as AxiosError["config"]
    : undefined;
  const method = contextMethod?.toUpperCase() ?? readAxiosRequestMethod(config);
  const rawPath = contextPath ?? readAxiosRequestPath(config);
  if (!context && !isServiceRecordSentrySignal(rawPath)) return null;
  return { isAxiosError: axiosError !== null, code, response, status, method, rawPath };
}

function getServiceRecordErrorDetails(
  error: unknown,
  context: ServiceRecordErrorContext | undefined,
  { isAxiosError, code, response, status, method, rawPath }: ServiceRecordDiagnostics,
): ServiceRecordEventDetails {
  const originalError = typeof error === "object" && error !== null ? error : null;
  if (originalError) reportedErrors.add(originalError);

  const path = sanitizeSentryUrl(rawPath) ?? "unknown";
  const statusLabel = status ? String(status) : "network";
  const operation = context?.operation ?? getServiceRecordOperation(rawPath, method);
  const originalName = readDiagnostic(() => originalError && "name" in originalError ? originalError.name : undefined);
  // The classifier only uses code and response on its Axios argument.
  const axiosDiagnostics = isAxiosError ? { code, response } as AxiosError : null;
  const errorKind = getServiceRecordErrorKind(error, originalName, status, method, axiosDiagnostics);
  const errorName = typeof originalName === "string" && originalName.length > 0
    ? (ERROR_NAMES.has(originalName) ? originalName : "other")
    : "unknown";
  const shouldReportDetail = !isAxiosError && (errorKind === "network" || errorKind === "abort" || errorKind === "timeout");
  const originalMessage = shouldReportDetail
    ? readDiagnostic(() => originalError && "message" in originalError ? originalError.message : undefined)
    : undefined;
  const errorDetail = typeof originalMessage === "string" && originalMessage.length > 0
    ? (ERROR_DETAILS.has(originalMessage) ? originalMessage : "unrecognized")
    : null;
  return {
    operation, method, path, status, statusLabel, statusTag: statusLabel, errorKind, errorName, errorDetail,
    code: getReportableErrorCode(context?.code ?? code),
  };
}

function getServiceRecordErrorMessage({ operation, method, path, statusLabel }: ServiceRecordEventDetails): string {
  return `Service-record ${operation} failed: ${method} ${path} (${statusLabel})`;
}

export function captureApiError(error: unknown): boolean {
  try {
    if (!isAxiosErrorLike(error) || reportedErrors.has(error)) return false;
    const code = readDiagnostic(() => error.code);
    if (code === "ERR_CANCELED") return false;

    const { status, response } = readAxiosResponse(error);
    const config = readDiagnostic(() => error.config) as AxiosError["config"];
    const rawPath = readAxiosRequestPath(config);
    const documentPath = templateDocumentPath(rawPath);
    // Delegate before recording: the service-record capture owns the shared dedupe entry.
    if (isServiceRecordSentrySignal(documentPath)) {
      if (status !== undefined && !isTransientReadStatus(status)) return false;
      const method = readAxiosRequestMethod(config);
      if (!isServiceRecordSentrySignal(rawPath)) return false;
      return captureServiceRecordError(error, {
        operation: getServiceRecordOperation(rawPath, method),
        // Reuse the guarded reads while preserving the original object for dedupe.
        [API_AXIOS_DIAGNOSTICS]: { isAxiosError: true, code, response, status, method, rawPath },
      });
    }
    if (typeof status === "number" && status < 500) return false;
    reportedErrors.add(error);

    const method = sanitizeSentryText(readAxiosRequestMethod(config));
    // Sanitize the document template; never attach request/response bodies or query strings.
    const path = (sanitizeSentryUrl(documentPath) ?? "unknown")
      .split("/")
      .map((segment) => /^\d+$/.test(segment) || (segment.length >= MIN_OPAQUE_ID_LENGTH && /\d/.test(segment)) ? ":id" : segment)
      .join("/");
    const statusLabel = status === undefined ? "network" : String(status);
    const runtime = typeof window === "undefined" ? "server" : "browser";
    const capturedError = Object.assign(
      new Error(`API request failed: ${method} ${path} (${statusLabel})`),
      { name: "ApiRequestError" },
    );

    Sentry.withScope((scope) => {
      scope.setLevel(status !== undefined && status >= 500 ? "error" : "warning");
      scope.setTag("feature", "api");
      scope.setTag("app", "mobile");
      scope.setTag("runtime", runtime);
      scope.setTag("handled", "true");
      scope.setTag("status_code", statusLabel);
      scope.setContext("api", {
        method,
        path,
        status: status ?? null,
        code: getReportableErrorCode(code),
        runtime,
      });
      scope.setFingerprint(["api-error", method, path, statusLabel]);
      Sentry.captureException(capturedError);
    });
    return true;
  } catch {
    return false;
  }
}

export function captureSessionRefreshNetworkError(error: unknown): boolean {
  try {
    // Fetch network failures are TypeErrors; HTTP refresh outcomes have their own error class.
    if (!(error instanceof TypeError) || reportedErrors.has(error)) return false;
    reportedErrors.add(error);
    // Construct an allowlisted API failure, never forwarding the raw message or stack.
    return captureApiError({
      isAxiosError: true,
      code: "ERR_NETWORK",
      config: { method: "post", url: "/api/auth/refresh" },
    });
  } catch {
    return false;
  }
}

export async function captureAndFlushApiError(error: unknown): Promise<void> {
  if (captureApiError(error)) {
    try {
      await Sentry.flush(2_000);
    } catch {
      // Observability must never replace the original proxy failure.
    }
  }
}

export async function captureAndFlushServiceRecordError(error: unknown): Promise<void> {
  if (captureServiceRecordError(error)) {
    try {
      await Sentry.flush(2_000);
    } catch {
      // Observability must never replace the original proxy failure.
    }
  }
}

export function captureServiceRecordResponseError(
  response: Pick<Response, "status">,
  context: Omit<ServiceRecordErrorContext, "status">,
): void {
  try {
    if (!isTransientReadStatus(response.status)) return;

    captureServiceRecordError(
      new Error(`Service-record request returned ${response.status}`),
      { ...context, status: response.status },
    );
  } catch {
    // Response metadata may be unavailable.
  }
}

export function captureServiceRecordUnreadableBody(
  response: Pick<Response, "status">,
  context: Omit<ServiceRecordErrorContext, "status">,
): void {
  try {
    const { status } = response;
    const { operation } = context;
    const method = (context.method ?? "unknown").toUpperCase();
    const path = sanitizeSentryUrl(context.path ?? "unknown") ?? "unknown";
    const statusLabel = "unreadable-body";
    const capturedError = Object.assign(
      new Error(`Service-record ${operation} failed: ${method} ${path} (${statusLabel})`),
      { name: "ServiceRecordError" },
    );
    captureServiceRecordEvent(capturedError, {
      operation, method, path, status, statusLabel, statusTag: String(status),
      code: "BODY_UNREADABLE",
      errorKind: "parse",
      errorName: "unknown",
      errorDetail: null,
    });
  } catch {
    // Observability must never interrupt the retry.
  }
}
