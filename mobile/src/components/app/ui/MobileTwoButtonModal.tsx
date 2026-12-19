"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";

import { ActionRow } from "@/components/ui/action-row";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  TWO_BUTTON_MODAL_ACTIONS,
  TWO_BUTTON_MODAL_BUTTON,
  TWO_BUTTON_MODAL_HEADER,
  TWO_BUTTON_MODAL_HIDDEN_TITLE,
  TWO_BUTTON_MODAL_LEFT_BUTTON,
  TWO_BUTTON_MODAL_QUESTION,
  TWO_BUTTON_MODAL_SURFACE,
} from "./two-button-modal-look";

const SOURCE_COMPONENT = "MobileTwoButtonModal";

interface MobileTwoButtonModalProps {
  "data-component": string;
  open: boolean;
  title: string;
  description?: string;
  cancelLabel: string;
  confirmLabel: string;
  confirmVariant?: "default" | "destructive";
  actionOrder?: "cancel-confirm";
  loading?: boolean;
  loadingLabel?: string;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  children?: ReactNode;
  onOpenChange: (open: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

// 모바일 상세 시트(z-70, 내부 z-100) 위에 떠야 하므로 공유 Dialog(z-50) 대신 자체 z-[200] 오버레이로 구성한다.
// 폭은 390px 모바일 프레임에 맞춰 캡 (공유 DialogContent의 데스크탑용 sm:max-w-lg/vw 기본값 회피).
export function MobileTwoButtonModal({
  "data-component": dataComponent,
  open,
  title,
  description,
  cancelLabel,
  confirmLabel,
  confirmVariant = "destructive",
  loading = false,
  loadingLabel = "처리 중",
  confirmDisabled = false,
  cancelDisabled = false,
  children,
  onOpenChange,
  onCancel,
  onConfirm,
}: MobileTwoButtonModalProps) {
  const sub = (suffix: string) => `${dataComponent}_${suffix}`;
  const hasDescription = typeof description === "string" && description.length > 0;
  const confirmButton = (
    <Button
      data-component={sub("confirm-button")}
      variant={confirmVariant}
      onClick={() => void onConfirm()}
      disabled={loading || confirmDisabled}
      loading={loading}
      loadingLabel={loadingLabel}
      className={TWO_BUTTON_MODAL_BUTTON}
    >
      {confirmLabel}
    </Button>
  );
  const cancelButton = (
    <Button
      data-component={sub("cancel-button")}
      variant="neutral"
      onClick={onCancel}
      disabled={loading || cancelDisabled}
      className={cn(TWO_BUTTON_MODAL_BUTTON, TWO_BUTTON_MODAL_LEFT_BUTTON)}
    >
      {cancelLabel}
    </Button>
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-component={sub("overlay")}
          className="fixed inset-0 z-[200] bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0"
        />
        <DialogPrimitive.Content
          data-component={dataComponent}
          data-source-component={SOURCE_COMPONENT}
          aria-busy={loading}
          {...(!hasDescription && { "aria-describedby": undefined })}
          className={cn(
            TWO_BUTTON_MODAL_SURFACE,
            "fixed top-1/2 left-1/2 z-[201] -translate-x-1/2 -translate-y-1/2 outline-none duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
          )}
        >
          <div
            className={TWO_BUTTON_MODAL_HEADER}
            data-component={sub("header")}
            data-testid="mobile-two-button-modal-header"
          >
            <DialogPrimitive.Title
              data-component={sub("title")}
              className={hasDescription ? TWO_BUTTON_MODAL_HIDDEN_TITLE : TWO_BUTTON_MODAL_QUESTION}
            >
              {title}
            </DialogPrimitive.Title>
            {hasDescription && (
              <DialogPrimitive.Description
                data-component={sub("description")}
                className={TWO_BUTTON_MODAL_QUESTION}
              >
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          {children}
          <ActionRow className={TWO_BUTTON_MODAL_ACTIONS} data-component={sub("actions")}>
            {cancelButton}
            {confirmButton}
          </ActionRow>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
