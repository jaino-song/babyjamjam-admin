"use client";

import type { ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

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

const SOURCE_COMPONENT = "ApprovalTwoButtonModal";
interface ApprovalTwoButtonModalProps {
  "data-component": string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
  cancelLabel?: ReactNode;
  approvalLabel: ReactNode;
  pendingLabel?: ReactNode;
  pendingDisplay?: "spinner" | "text";
  onApprove: () => void | Promise<void>;
  isPending?: boolean;
  approvalDisabled?: boolean;
  approvalVariant?: "positive" | "destructive";
  isDescriptionVisuallyHidden?: boolean;
  size?: "compact" | "detail";
}

export function ApprovalTwoButtonModal({
  "data-component": dataComponent,
  open,
  onOpenChange,
  title,
  description,
  children,
  cancelLabel = "취소",
  approvalLabel,
  pendingLabel,
  pendingDisplay = "spinner",
  onApprove,
  isPending = false,
  approvalDisabled = false,
  approvalVariant = "positive",
  isDescriptionVisuallyHidden = true,
  size = "compact",
}: ApprovalTwoButtonModalProps) {
  const sub = (suffix: string) => `${dataComponent}_${suffix}`;
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) return;
    onOpenChange(nextOpen);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-component={sub("overlay")}
          className="fixed inset-0 z-[250] bg-black/45 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0"
        />
        <DialogPrimitive.Content
          data-component={dataComponent}
          data-source-component={SOURCE_COMPONENT}
          onOpenAutoFocus={(event) => {
            if (size === "detail") event.preventDefault();
          }}
          className={cn(
            TWO_BUTTON_MODAL_SURFACE,
            "fixed left-1/2 top-1/2 z-[251] -translate-x-1/2 -translate-y-1/2 outline-none duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
            size === "detail" && "max-h-[calc(100dvh-2rem)]",
          )}
        >
          <div
            data-component={sub("header")}
            className={TWO_BUTTON_MODAL_HEADER}
          >
            <DialogPrimitive.Title
              data-component={sub("title")}
              className={isDescriptionVisuallyHidden ? TWO_BUTTON_MODAL_QUESTION : TWO_BUTTON_MODAL_HIDDEN_TITLE}
            >
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description
              data-component={sub("description")}
              className={isDescriptionVisuallyHidden ? TWO_BUTTON_MODAL_HIDDEN_TITLE : TWO_BUTTON_MODAL_QUESTION}
            >
              {description}
            </DialogPrimitive.Description>
          </div>

          {children ? (
            <div
              data-component={sub("body")}
              className={cn("min-h-0", size === "detail" && "overflow-y-auto")}
            >
              {children}
            </div>
          ) : null}

          <ActionRow data-component={sub("footer")} className={TWO_BUTTON_MODAL_ACTIONS}>
            <Button
              type="button"
              variant="neutral"
              className={cn(TWO_BUTTON_MODAL_BUTTON, TWO_BUTTON_MODAL_LEFT_BUTTON)}
              data-component={sub("cancel")}
              disabled={isPending}
              onClick={() => handleOpenChange(false)}
            >
              {cancelLabel}
            </Button>
            <Button
              type="button"
              variant={approvalVariant === "destructive" ? "destructive" : "default"}
              className={TWO_BUTTON_MODAL_BUTTON}
              data-component={sub("approve")}
              disabled={isPending || approvalDisabled}
              loading={pendingDisplay === "spinner" && isPending}
              loadingLabel={pendingLabel ?? "처리 중"}
              aria-busy={isPending || undefined}
              onClick={() => void onApprove()}
            >
              {pendingDisplay === "text" && isPending ? (pendingLabel ?? approvalLabel) : approvalLabel}
            </Button>
          </ActionRow>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
