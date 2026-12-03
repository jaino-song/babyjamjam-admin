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

interface ServiceRecordErrorContext {
  operation: ServiceRecordOperation;
  method?: string;
  path?: string;
  status?: number;
  code?: string;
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

function getBorrowableStackLines(stack: unknown, name: unknown, message: unknown): string[] {
  if (typeof stack !== "string" || stack.length === 0) return [];

  if (typeof name === "string" && typeof message === "string") {
    const header = message === "" ? name : `${name}: ${message}`;
    if (stack === header) return [];
    if (stack.startsWith(`${header}\n`)) {
      const lines = stack.slice(header.length + 1).split("\n");
      // A cached V8 stack may still include the rest of a shortened message.
      return lines.every((line) => /^ {4}at \S/.test(line)) ? lines : [];
    }
  }

  // WebKit and Gecko omit the header. Ignore whitespace only in known frame prefixes.
  const framePrefix = /^(?:[A-Za-z.]+(?: [A-Za-z.]+)?\*)*(?:(?:global|module|eval) code)?/;
  const lines = stack.split("\n");
  return lines.every((line) => !/\s/.test(line.trim().replace(framePrefix, ""))) ? lines : [];
}

function getRequestPath(url: string | undefined): string {
  if (!url) return "unknown";

  try {
    return new URL(url, "https://api.local").pathname;
  } catch {
    return url.split(/[?#]/, 1)[0] || "unknown";
  }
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
  if (name === "TimeoutError" || axiosError?.code === "ECONNABORTED" || axiosError?.code === "ETIMEDOUT") {
    return "timeout";
  }
  if (error instanceof TypeError || (axiosError && !axiosError.response)) return "network";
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

    const axiosError = isAxiosErrorLike(error) ? error : null;
    if (axiosError?.code === "ERR_CANCELED") return false;

    const status = context?.status ?? axiosError?.response?.status;
    if (typeof status === "number" && !isTransientReadStatus(status)) return false;

    const method = (
      context?.method
      ?? axiosError?.config?.method
      ?? "unknown"
    ).toUpperCase();
    const rawPath = context?.path ?? getRequestPath(axiosError?.config?.url);
    if (!context && !isServiceRecordSentrySignal(rawPath)) return false;

    if (typeof error === "object" && error !== null) {
      reportedErrors.add(error);
    }

    const path = sanitizeSentryUrl(rawPath) ?? "unknown";
    const statusLabel = status ? String(status) : "network";
    const operation = context?.operation ?? getServiceRecordOperation(rawPath, method);
    const originalError = typeof error === "object" && error !== null ? error : null;
    const originalName = readDiagnostic(() => originalError && "name" in originalError ? originalError.name : undefined);
    const errorKind = getServiceRecordErrorKind(error, originalName, status, method, axiosError);
    const errorName = typeof originalName === "string" && originalName.length > 0
      ? (ERROR_NAMES.has(originalName) ? originalName : "other")
      : "unknown";
    const shouldReportDetail = !axiosError && (errorKind === "network" || errorKind === "abort" || errorKind === "timeout");
    const hasEngineStack = error instanceof Error;
    const originalMessage = shouldReportDetail || hasEngineStack
      ? readDiagnostic(() => originalError && "message" in originalError ? originalError.message : undefined)
      : undefined;
    const errorDetail = shouldReportDetail && typeof originalMessage === "string" && originalMessage.length > 0
      ? (ERROR_DETAILS.has(originalMessage) ? originalMessage : "unrecognized")
      : null;
    const capturedError = Object.assign(
      new Error(`Service-record ${operation} failed: ${method} ${path} (${statusLabel})`),
      { name: "ServiceRecordError" },
    );
    const originalStack = hasEngineStack ? readDiagnostic(() => error.stack) : undefined;
    const borrowedLines = getBorrowableStackLines(originalStack, originalName, originalMessage);
    if (borrowedLines.length > 0) {
      capturedError.stack = [
        capturedError.toString(),
        sanitizeSentryText(borrowedLines.join("\n")),
      ].join("\n");
    }

    captureServiceRecordEvent(capturedError, {
      operation, method, path, status, statusLabel, statusTag: statusLabel, errorKind, errorName, errorDetail,
      code: getReportableErrorCode(context?.code ?? axiosError?.code),
    });
    return true;
  } catch {
    return false;
  }
}

export function captureApiError(error: unknown): boolean {
  try {
    if (!isAxiosErrorLike(error) || error.code === "ERR_CANCELED") return false;
    if (reportedErrors.has(error)) return false;

    const status = error.response?.status;
    if (error.response && typeof status !== "number") return false;

    const rawPath = getRequestPath(error.config?.url);
    const documentPath = templateDocumentPath(rawPath);
    // Delegate before recording: the service-record capture owns the shared dedupe entry.
    if (isServiceRecordSentrySignal(documentPath)) return captureServiceRecordError(error);
    if (typeof status === "number" && status < 500) return false;
    reportedErrors.add(error);

    const method = sanitizeSentryText((error.config?.method ?? "unknown").toUpperCase());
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
        code: getReportableErrorCode(error.code),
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
