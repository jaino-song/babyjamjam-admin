import { NextRequest, NextResponse } from "next/server";

import { getAuthHeaders, getAuthToken, NO_STORE_CACHE_CONTROL } from "@/lib/api/route-utils";
import { serverAPIClient } from "@/lib/api/server";
import {
  cancelDocumentJobSchema, DOCUMENT_JOBS_BRANCH_HEADER, projectContractJobs,
  retryDocumentJobSchema, type DocumentJobAction,
} from "@/lib/eformsign/document-jobs-contract";
import {
  manualRecoveryJobIdSchema, matchesManualRecoveryClaim, openManualRecoveryResponseSchema,
  sanitizeManualRecoveryError, verifyManualRecoveryRequestSchema, verifyManualRecoveryResponseSchema,
  type VerifyManualRecoveryRequest,
} from "@/lib/eformsign/manual-recovery-contract";

const UPSTREAM_PATH = "/eformsign-docs/jobs";
const SAFE_ERROR_STATUSES = [401, 403, 404, 409, 410, 503];
const ALLOWED_ACTION_ERRORS = new Set(["JOB_NOT_RECOVERABLE", "JOB_NOT_RETRYABLE", "JOB_NOT_CANCELLABLE"]);

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } });
}

function refusal(status: number, body: unknown) {
  if (!SAFE_ERROR_STATUSES.includes(status)) return json({ code: "RECOVERY_UNAVAILABLE" }, 502);
  if (status === 401) return json({ code: "AUTH_REQUIRED" }, status);
  if (status === 403) return json({ code: "ACCESS_DENIED" }, status);
  if (status === 404) return json({ code: "RESOURCE_NOT_FOUND" }, status);
  const code = (body as { code?: unknown } | null)?.code;
  if (status === 409 && typeof code === "string" && ALLOWED_ACTION_ERRORS.has(code)) return json({ code }, status);
  return json(sanitizeManualRecoveryError(body), status);
}

function authorize(request: NextRequest) {
  const token = getAuthToken(request);
  if (!token) return json({ code: "AUTH_REQUIRED" }, 401);

  // Check the client's branch against the selected branch cookie. The upstream
  // still authorizes the authenticated principal and owns all job mutations.
  const branch = request.cookies.get("selected_branch_id")?.value;
  if (!branch || request.headers.get(DOCUMENT_JOBS_BRANCH_HEADER) !== branch) {
    return json({ code: "BRANCH_SELECTION_REQUIRED" }, 403);
  }
  return getAuthHeaders(token);
}

export async function documentJobsGet(request: NextRequest): Promise<NextResponse> {
  const headers = authorize(request);
  if (headers instanceof NextResponse) return headers;

  try {
    const response = await serverAPIClient.get<unknown>(UPSTREAM_PATH, {
      headers, maxRedirects: 0, validateStatus: () => true,
    });
    if (response.status !== 200) return refusal(response.status, response.data);
    return json(projectContractJobs(response.data), 200);
  } catch {
    return json({ code: "RECOVERY_UNAVAILABLE" }, 502);
  }
}

export interface JobRouteContext { params: Promise<{ jobId: string }> }

export async function documentJobPost(
  request: NextRequest, { params }: JobRouteContext, action: DocumentJobAction,
): Promise<NextResponse> {
  const headers = authorize(request);
  if (headers instanceof NextResponse) return headers;
  const { jobId } = await params;
  if (!manualRecoveryJobIdSchema.safeParse(jobId).success) return json({ code: "VALIDATION_FAILED" }, 400);

  let body: VerifyManualRecoveryRequest | undefined;
  try {
    const raw = await request.text();
    if (action === "recovery/verify") body = verifyManualRecoveryRequestSchema.parse(JSON.parse(raw));
    else if (raw !== "") return json({ code: "VALIDATION_FAILED" }, 400);
  } catch {
    return json({ code: "VALIDATION_FAILED" }, 400);
  }

  try {
    const response = await serverAPIClient.post<unknown>(`${UPSTREAM_PATH}/${encodeURIComponent(jobId)}/${action}`, body, {
      headers: action === "recovery/open" ? { ...headers, "x-eformsign-editor": "embedded-create-v1" } : headers,
      maxRedirects: 0, validateStatus: () => true, timeout: 170_000,
    });
    if (response.status !== 200) return refusal(response.status, response.data);

    if (action === "retry") return json(retryDocumentJobSchema.parse(response.data), 200);
    if (action === "cancel") {
      const result = cancelDocumentJobSchema.parse(response.data);
      if (result.jobId.toLowerCase() === jobId.toLowerCase()) return json(result, 200);
    } else {
      const schema = action === "recovery/open" ? openManualRecoveryResponseSchema : verifyManualRecoveryResponseSchema;
      const result = schema.parse(response.data);
      if (matchesManualRecoveryClaim(result, jobId, body?.claimEpoch)) return json(result, 200);
    }
  } catch {
    return json({ code: "RECOVERY_UNAVAILABLE" }, 502);
  }
  return json({ code: "RECOVERY_UNAVAILABLE" }, 502);
}
