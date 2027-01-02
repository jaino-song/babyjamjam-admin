"use client";

import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { useContractDetail } from "@/features/contracts/use-contract-detail";
import { useDocumentDeletion } from "@/features/contracts/use-document-deletion";

interface DocumentDeleteDialogProps {
  "data-component": string;
  documentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}

/** Confirms a deletion against the document's own settled detail, read while the dialog is open. */
export function DocumentDeleteDialog({
  "data-component": dataComponent,
  documentId,
  open,
  onOpenChange,
  onDeleted,
}: DocumentDeleteDialogProps) {
  const { query, isCurrent, isRenderedDetailSettled } = useContractDetail(documentId, { enabled: open });
  const { deleteDocument, isPending } = useDocumentDeletion();
  const isUnavailable = query.isError && !query.isFetching;

  const handleApprove = async () => {
    if (isUnavailable) {
      void query.refetch();
      return;
    }
    if (!isCurrent || !isRenderedDetailSettled()) return;
    if (!(await deleteDocument(documentId))) return;
    onOpenChange(false);
    onDeleted?.();
  };

  return (
    <TwoButtonModal
      open={open}
      onOpenChange={(next) => {
        if (!isPending) onOpenChange(next);
      }}
      data-component={dataComponent}
      size="review"
      isDescriptionVisuallyHidden={false}
      title="문서를 삭제하시겠습니까?"
      description={isUnavailable
        ? "문서의 최신 상태를 확인하지 못했어요. 다시 확인한 뒤 삭제할 수 있어요."
        : "전자문서가 취소되어 수신자가 더 이상 서명할 수 없어요. 복구할 수 없어요."}
      approvalLabel={isUnavailable ? "다시 확인" : "삭제"}
      pendingLabel="삭제 중"
      approvalVariant={isUnavailable ? "positive" : "destructive"}
      isPending={isPending}
      approvalDisabled={!isUnavailable && !isCurrent}
      onApprove={() => void handleApprove()}
    />
  );
}
