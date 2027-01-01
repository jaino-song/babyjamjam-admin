"use client";

import { useMutation } from "@tanstack/react-query";
import { normalizeApiError } from "@babyjamjam/shared";

import { useEnqueueEformsignDocumentFinalization } from "@/hooks/useEformsignDocumentJobs";
import { useToast } from "@/hooks/use-toast";
import type { EnqueueEformsignDocumentJobResponse } from "@/services/api";

export function createFinalizeRequestKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `finalize-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Starts the background 검토완료 job for a document and reports the outcome in a toast.
 * `onAccepted` runs only when the job started or is already in progress, so callers close
 * their dialogs there and keep them open for a retry otherwise.
 */
export function useDocumentFinalization(
  documentId: string,
  { onAccepted }: { onAccepted: () => void },
) {
  const { toast } = useToast();
  const enqueueFinalization = useEnqueueEformsignDocumentFinalization();

  return useMutation({
    mutationFn: ({ endDate }: { endDate?: string }): Promise<EnqueueEformsignDocumentJobResponse> =>
      enqueueFinalization.mutateAsync({
        requestKey: createFinalizeRequestKey(),
        documentId,
        prefillEndDate: endDate,
      }),
    onSuccess: ({ existing, status }) => {
      // `existing` means the server kept a prior finalize job for this document
      // (the active key survives queued/processing and requires_attention), so
      // nothing new was created and "시작했어요" would be false.
      if (existing && (status === "failed" || status === "requires_attention")) {
        toast({
          variant: "destructive",
          title: "최종 확인을 마치지 못했어요",
          description: "이 계약서의 검토완료 작업이 처리중 목록에 남아 있어요. 처리중 목록에서 확인해 주세요.",
        });
        return;
      }
      onAccepted();
      if (existing) {
        toast({ description: "이 계약서의 검토완료가 이미 처리 중이에요." });
        return;
      }
      toast({ description: "전자문서 작업을 시작했어요" });
    },
    onError: (error) => {
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        variant: "destructive",
        title: "최종 확인을 마치지 못했어요",
        description: normalized.verified ? normalized.message : "잠시 후 다시 시도해 주세요",
      });
    },
  });
}
