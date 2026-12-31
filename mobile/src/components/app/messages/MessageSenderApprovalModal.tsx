"use client";

import { useRef } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import {
  TWO_BUTTON_MODAL_ACTIONS,
  TWO_BUTTON_MODAL_BUTTON,
  TWO_BUTTON_MODAL_HEADER,
  TWO_BUTTON_MODAL_HIDDEN_TITLE,
  TWO_BUTTON_MODAL_LEFT_BUTTON,
  TWO_BUTTON_MODAL_QUESTION,
  TWO_BUTTON_MODAL_SURFACE,
} from "@/components/app/ui/two-button-modal-look";
import { ActionRow } from "@/components/ui/action-row";
import { Button } from "@/components/ui/button";
import { DialogHeader } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface MessageSenderApprovalModalProps {
  open: boolean;
  isApprovalPending?: boolean;
  needsRequestPermission: boolean;
  onOpenChange: (open: boolean) => void;
  onCancel: () => void;
  onRequest: () => void;
}

export function MessageSenderApprovalModal({
  open,
  isApprovalPending = false,
  needsRequestPermission,
  onOpenChange,
  onCancel,
  onRequest,
}: MessageSenderApprovalModalProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const isConfirmOnly = isApprovalPending || needsRequestPermission;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-component="mobile_messages_sender-approval-modal_overlay"
          className="fixed inset-0 z-[200] bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0"
        />
        <DialogPrimitive.Content
          ref={contentRef}
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            contentRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
          }}
          data-component="mobile_messages_sender-approval-modal_panel"
          // Inline styles preserve the panel shape against the unlayered global :focus-visible rule.
          style={{ outline: "none", borderRadius: "16px" }}
          className={cn(
            TWO_BUTTON_MODAL_SURFACE,
            "fixed top-1/2 left-1/2 z-[201] -translate-x-1/2 -translate-y-1/2 outline-none duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
          )}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <DialogHeader
            className={TWO_BUTTON_MODAL_HEADER}
            data-component="mobile_messages_sender-approval-modal_panel_header"
          >
            <DialogPrimitive.Title
              data-component="mobile_messages_sender-approval-modal_panel_header_title"
              className={isConfirmOnly ? TWO_BUTTON_MODAL_QUESTION : TWO_BUTTON_MODAL_HIDDEN_TITLE}
            >
              {isApprovalPending
                ? "메시지 발송 신청 승인 대기중 입니다."
                : needsRequestPermission
                ? "지점장 또는 매니저 권한이 필요합니다."
                : "메시지 전송 권한이 필요합니다."}
            </DialogPrimitive.Title>
            {isConfirmOnly ? (
              <DialogPrimitive.Description
                data-component="mobile_messages_sender-approval-modal_panel_header_description"
                className={TWO_BUTTON_MODAL_HIDDEN_TITLE}
              >
                {isApprovalPending
                  ? "메시지 발송 신청이 승인 대기중입니다."
                  : "현재 계정은 메시지 발송 기능 신청 권한이 없습니다."}
              </DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description
                data-component="mobile_messages_sender-approval-modal_panel_header_description"
                className={TWO_BUTTON_MODAL_QUESTION}
              >
                메시지 전송 권한이 필요합니다. 문자 발신번호 승인 신청을 완료해야 메시지를 발송할 수 있습니다.
              </DialogPrimitive.Description>
            )}
          </DialogHeader>
          <ActionRow className={TWO_BUTTON_MODAL_ACTIONS} data-component="mobile_messages_sender-approval-modal_panel_actions">
            {isConfirmOnly ? (
              <Button type="button" variant="default" className={TWO_BUTTON_MODAL_BUTTON} onClick={onCancel}>
                확인
              </Button>
            ) : (
              <>
                <Button type="button" variant="neutral" className={cn(TWO_BUTTON_MODAL_BUTTON, TWO_BUTTON_MODAL_LEFT_BUTTON)} onClick={onCancel}>
                  취소
                </Button>
                <Button type="button" variant="default" className={TWO_BUTTON_MODAL_BUTTON} onClick={onRequest}>
                  신청하기
                </Button>
              </>
            )}
          </ActionRow>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
