import type { QueryClient, QueryState } from "@tanstack/react-query";

import type { EformsignDocument } from "@/lib/eformsign/types";

export const contractDetailQueryKey = (documentId: string) =>
  ["eformsign-documents", "detail", documentId] as const;

// A detail response may back a submission only while it is a settled success: a refetch in
// flight, an invalidation or a rejected refetch (which keeps the cached data for display)
// means the cached signature state may no longer match the server. The response must also be
// for the requested document: another document's data never backs this document's submission.
export function isContractDetailQueryCurrent(
  state: QueryState<EformsignDocument> | undefined,
  documentId: string,
): boolean {
  return (
    state !== undefined &&
    state.data !== undefined &&
    state.data.id === documentId &&
    state.status === "success" &&
    state.fetchStatus === "idle" &&
    !state.isInvalidated
  );
}

export function readContractDetailQueryState(queryClient: QueryClient, documentId: string) {
  return queryClient.getQueryState<EformsignDocument>(contractDetailQueryKey(documentId));
}
