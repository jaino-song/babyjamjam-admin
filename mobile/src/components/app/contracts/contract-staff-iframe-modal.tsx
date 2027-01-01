import { X } from "lucide-react";

import { Button } from "@/components/ui/button";

export function ContractStaffIframeModal({
  iframeId,
  onClose,
}: {
  iframeId: string;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[200] flex flex-col bg-[hsl(var(--v3-dim-white))]" data-component="mobile_contracts_staff-iframe-modal">
      <div className="flex h-14 items-center justify-between border-b border-v3-border bg-white px-4 text-base font-bold text-v3-dark">
        <span>계약서 최종 확인</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          className="rounded-xl text-v3-text [&_svg]:size-5"
          aria-label="닫기"
        >
          <X size={20} strokeWidth={2.5} />
        </Button>
      </div>
      <iframe
        id={iframeId}
        className="w-full flex-1 border-0 bg-white"
        title="staff completion"
      />
    </div>
  );
}
