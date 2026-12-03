import * as Sentry from "@sentry/nextjs";
import type { AxiosError } from "axios";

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

const reportedErrors = new WeakSet<object>();
const MAX_ERROR_NAME_LENGTH = 64;
const MAX_ERROR_DETAIL_LENGTH = 120;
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

function isAxiosErrorLike(error: unknown): error is AxiosError {
  return (
    typeof error === "object"
    && error !== null
    && "isAxiosError" in error
    && error.isAxiosError === true
  );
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
): "http" | "other" | "abort" | "timeout" | "network" {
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

export function captureServiceRecordError(
  error: unknown,
  context?: ServiceRecordErrorContext,
): boolean {
  if (typeof error === "object" && error !== null && reportedErrors.has(error)) return false;

  const axiosError = isAxiosErrorLike(error) ? error : null;
  if (axiosError?.code === "ERR_CANCELED") return false;

  const status = context?.status ?? axiosError?.response?.status;
  if (typeof status === "number" && status < 500) return false;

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
  const originalName = originalError && "name" in originalError ? originalError.name : undefined;
  const errorKind = getServiceRecordErrorKind(error, originalName, status, method, axiosError);
  const errorName = sanitizeSentryText(typeof originalName === "string" && originalName.length > 0
    ? originalName
    : "unknown").slice(0, MAX_ERROR_NAME_LENGTH);
  let errorDetail: string | null = null;
  if (
    !axiosError
    && (errorKind === "network" || errorKind === "abort" || errorKind === "timeout")
    && originalError && "message" in originalError
  ) {
    const { message } = originalError;
    if (typeof message === "string" && message.length > 0) {
      errorDetail = sanitizeSentryText(message).slice(0, MAX_ERROR_DETAIL_LENGTH);
    }
  }
  const browserState = typeof window === "undefined"
    ? null
    : { online: navigator.onLine, visibility: document.visibilityState };
  const runtime = browserState ? "browser" : "server";
  const capturedError = Object.assign(
    new Error(`Service-record ${operation} failed: ${method} ${path} (${statusLabel})`),
    { name: "ServiceRecordError" },
  );
  if (error instanceof Error && error.stack) {
    capturedError.stack = [
      capturedError.toString(),
      ...sanitizeSentryText(error.stack).split("\n").slice(1),
    ].join("\n");
  }

  Sentry.withScope((scope) => {
    scope.setLevel(status && status >= 500 ? "error" : "warning");
    scope.setTag(SERVICE_RECORD_SENTRY_TAG, SERVICE_RECORD_SENTRY_FEATURE);
    scope.setTag("app", "mobile");
    scope.setTag("runtime", runtime);
    scope.setTag("operation", operation);
    scope.setTag("handled", "true");
    scope.setTag("status_code", statusLabel);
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
      code: context?.code ?? axiosError?.code ?? null,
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
  return true;
}

export function captureApiError(error: unknown): boolean {
  if (!isAxiosErrorLike(error) || error.code === "ERR_CANCELED") return false;
  if (reportedErrors.has(error)) return false;

  const status = error.response?.status;
  if (error.response && (typeof status !== "number" || status < 500)) return false;

  const rawPath = getRequestPath(error.config?.url);
  const documentPath = templateDocumentPath(rawPath);
  // Delegate before recording: the service-record capture owns the shared dedupe entry.
  if (isServiceRecordSentrySignal(documentPath)) return captureServiceRecordError(error);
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
      code: error.code ? sanitizeSentryText(error.code) : null,
      runtime,
    });
    scope.setFingerprint(["api-error", method, path, statusLabel]);
    Sentry.captureException(capturedError);
  });
  return true;
}

export function captureSessionRefreshNetworkError(error: unknown): boolean {
  // Fetch network failures are TypeErrors; HTTP refresh outcomes have their own error class.
  if (!(error instanceof TypeError) || reportedErrors.has(error)) return false;
  reportedErrors.add(error);
  // Construct an allowlisted API failure, never forwarding the raw message or stack.
  return captureApiError({
    isAxiosError: true,
    code: "ERR_NETWORK",
    config: { method: "post", url: "/api/auth/refresh" },
  });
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
  if (response.status < 500) return;

  captureServiceRecordError(
    new Error(`Service-record request returned ${response.status}`),
    { ...context, status: response.status },
  );
}
