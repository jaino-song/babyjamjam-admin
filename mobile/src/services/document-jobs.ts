"use client";

import { parse } from "cookie";

import { authenticatedFetch } from "@/lib/api/authenticated-fetch";
import { getApplicationSessionRefreshGeneration, refreshApplicationSession } from "@/lib/auth/session-refresh";
import {
  cancelDocumentJobSchema, contractJobsSchema, DOCUMENT_JOBS_BRANCH_HEADER, DOCUMENT_JOBS_PATH,
  retryDocumentJobSchema, type DocumentJobAction,
} from "@/lib/eformsign/document-jobs-contract";
import {
  manualRecoveryJobIdSchema, matchesManualRecoveryClaim, openManualRecoveryResponseSchema,
  verifyManualRecoveryRequestSchema, verifyManualRecoveryResponseSchema,
} from "@/lib/eformsign/manual-recovery-contract";

export class DocumentJobRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super("Document job request failed");
  }
}

export function isDocumentJobsBranchCurrent(branchId: string): boolean {
  return parse(document.cookie).selected_branch_id === branchId;
}

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 200) {
    const code = (body as { code?: unknown } | null)?.code;
    throw new DocumentJobRequestError(response.status, typeof code === "string" ? code : undefined);
  }
  return body;
}

async function post(branchId: string, jobId: string, action: DocumentJobAction, signal: AbortSignal, body?: object) {
  manualRecoveryJobIdSchema.parse(jobId);
  if (!isDocumentJobsBranchCurrent(branchId)) throw new DocumentJobRequestError(403, "BRANCH_SELECTION_REQUIRED");

  const generation = getApplicationSessionRefreshGeneration();
  const response = await fetch(`${DOCUMENT_JOBS_PATH}/${encodeURIComponent(jobId)}/${action}`, {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    headers: {
      [DOCUMENT_JOBS_BRANCH_HEADER]: branchId,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  // Refresh the session for the user's next action. An ambiguous mutation is never replayed.
  if (response.status === 401 && !signal.aborted && isDocumentJobsBranchCurrent(branchId)) {
    await refreshApplicationSession(generation).catch(() => undefined);
  }
  return readResponse(response);
}

export const documentJobsService = {
  async list(branchId: string, signal?: AbortSignal) {
    if (!isDocumentJobsBranchCurrent(branchId)) throw new DocumentJobRequestError(403, "BRANCH_SELECTION_REQUIRED");
    const response = await authenticatedFetch(DOCUMENT_JOBS_PATH, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      headers: { [DOCUMENT_JOBS_BRANCH_HEADER]: branchId },
      signal,
    });
    return contractJobsSchema.parse(await readResponse(response)).requiresAttention;
  },
  async open(branchId: string, jobId: string, signal: AbortSignal) {
    const claim = openManualRecoveryResponseSchema.parse(await post(branchId, jobId, "recovery/open", signal));
    if (!matchesManualRecoveryClaim(claim, jobId)) throw new Error("Invalid recovery identity");
    return claim;
  },
  async verify(branchId: string, jobId: string, claimEpoch: string, signal: AbortSignal) {
    const body = verifyManualRecoveryRequestSchema.parse({ claimEpoch });
    const result = verifyManualRecoveryResponseSchema.parse(await post(branchId, jobId, "recovery/verify", signal, body));
    if (!matchesManualRecoveryClaim(result, jobId, claimEpoch)) throw new Error("Invalid recovery identity");
    return result;
  },
  async retry(branchId: string, jobId: string, signal: AbortSignal) {
    return retryDocumentJobSchema.parse(await post(branchId, jobId, "retry", signal));
  },
  async cancel(branchId: string, jobId: string, signal: AbortSignal) {
    const result = cancelDocumentJobSchema.parse(await post(branchId, jobId, "cancel", signal));
    if (result.jobId.toLowerCase() !== jobId.toLowerCase()) throw new Error("Invalid document job identity");
    return result;
  },
};
