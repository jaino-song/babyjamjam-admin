"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi } from "@/services/api";
import {
  contractDetailQueryKey,
  isContractDetailQueryCurrent,
  readContractDetailQueryState,
} from "./contract-detail-query";

/** Reads one document's stored detail, sharing the cache of the 전자문서 page. */
export function useContractDetail(documentId: string, { enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const query = useQuery<EformsignDocument>({
    queryKey: contractDetailQueryKey(documentId),
    queryFn: async () => {
      const response = await eformsignApi.getDocument(documentId);
      if (response.id !== documentId) throw new Error("Contract detail response is for another document");
      return response;
    },
    enabled,
    staleTime: 1000 * 60,
    refetchOnWindowFocus: false,
  });
  const detail = query.data?.id === documentId ? query.data : undefined;

  return {
    query,
    detail,
    /** Only a settled, successful detail may back a submission. */
    isCurrent: detail !== undefined && !query.isError && !query.isFetching,
    /** Re-read at submit time: the cache may have moved on since the last render. */
    isRenderedDetailSettled: () =>
      isContractDetailQueryCurrent(readContractDetailQueryState(queryClient, documentId), documentId)
      && queryClient.getQueryData(contractDetailQueryKey(documentId)) === query.data,
  };
}
