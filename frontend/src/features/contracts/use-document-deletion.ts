"use client";

import { normalizeApiError, summarizeErrorForLog } from "@babyjamjam/shared";

import { useDeleteEformsignDocument } from "@/hooks/useEformsignDocuments";
import { useToast } from "@/hooks/use-toast";

/**
 * Cancels and purges one e-document and reports the outcome in a toast. Callers decide whether the
 * document may be deleted; `deleteDocument` resolves to true only when the server confirmed it.
 */
export function useDocumentDeletion() {
  const { toast } = useToast();
  const mutation = useDeleteEformsignDocument();

  const deleteDocument = async (documentId: string): Promise<boolean> => {
    try {
      const response = await mutation.mutateAsync(documentId);
      if (!response.result?.success_result?.includes(documentId)) {
        // Upstream per-item failure detail is never forwarded; locally
        // authored copy covers the vendor-side delete failure.
        throw new Error("문서 삭제에 실패했어요.");
      }
      toast({
        variant: "success",
        title: "문서를 삭제했어요",
        description: "선택한 문서를 목록에서 지웠어요",
      });
      return true;
    } catch (error) {
      console.error("Failed to delete contract document:", summarizeErrorForLog(error));
      // Registered problem message (verified) or locally authored copy —
      // upstream internals are never rendered.
      const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
      toast({
        title: "문서를 삭제하지 못했어요",
        description: normalized.verified ? normalized.message : "문서 삭제에 실패했어요.",
        variant: "destructive",
      });
      return false;
    }
  };

  return { deleteDocument, isPending: mutation.isPending };
}
