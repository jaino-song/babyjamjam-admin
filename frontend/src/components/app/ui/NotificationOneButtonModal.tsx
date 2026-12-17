"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

type NotificationButtonVariant = "positive" | "destructive" | "neutral";

const SOURCE_COMPONENT = "NotificationOneButtonModal";
const DEFAULT_DATA_COMPONENT = "desktop_v3_notification-one-button-modal";

export interface NotificationOneButtonModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  titleAriaLabel?: string;
  description: ReactNode;
  buttonLabel?: ReactNode;
  buttonVariant?: NotificationButtonVariant;
  onAcknowledge: () => void;
  isDescriptionVisuallyHidden?: boolean;
  "data-component"?: string;
  dataComponent?: string;
}

export function NotificationOneButtonModal({
  open,
  onOpenChange,
  title,
  titleAriaLabel,
  description,
  buttonLabel = "확인",
  buttonVariant = "positive",
  onAcknowledge,
  isDescriptionVisuallyHidden = true,
  "data-component": canonicalDataComponent,
  dataComponent: legacyDataComponent,
}: NotificationOneButtonModalProps) {
  const canonicalDataComponentBase = canonicalDataComponent || undefined;
  const dataComponent =
    canonicalDataComponentBase ?? legacyDataComponent ?? DEFAULT_DATA_COMPONENT;
  const sub = (suffix: string) =>
    canonicalDataComponentBase
      ? `${canonicalDataComponentBase}_${suffix}`
      : `${dataComponent}-${suffix}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-component={dataComponent}
        data-source-component={SOURCE_COMPONENT}
        className="flex aspect-[5/3] flex-col sm:max-w-[calc(300px*var(--glint-ui-scale,1))]"
      >
        <DialogHeader
          data-component={sub("header")}
          className="flex-1 justify-center pb-0 text-center sm:text-center"
        >
          <DialogTitle
            data-component={sub("title")}
            aria-label={titleAriaLabel}
            className="text-[calc(14px*var(--glint-ui-text-scale,1))] leading-5"
          >
            {title}
          </DialogTitle>
          <DialogDescription
            data-component={sub("description")}
            className={cn(
              "mt-[calc(6px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-text-scale,1))] leading-[calc(20px*var(--glint-ui-text-scale,1))] text-v3-text-muted",
              isDescriptionVisuallyHidden && "sr-only",
            )}
          >
            {description}
          </DialogDescription>
        </DialogHeader>

        <DialogFooter
          data-component={sub("footer")}
          className="pt-0 sm:justify-stretch"
        >
          <Button
            type="button"
            variant={buttonVariant}
            size="sm"
            className="w-full"
            data-component={sub("acknowledge")}
            onClick={onAcknowledge}
          >
            {buttonLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
