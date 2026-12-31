import type { PrepareServiceRecordLinkResponse } from "@babyjamjam/shared/types/service-record";
import { type ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { ReceiptLinkPreparation as ReceiptLinkPreparationResponse } from "@/services/api";
import { TemplateFieldGrid } from "./TemplateFieldGrid";

export type TemplateMessageDeliveryMode = "sms" | "service-feedback-link" | "receipt-link";

export type ServiceRecordLinkPreparation = PrepareServiceRecordLinkResponse & {
  scheduleId: number;
  serviceStartDate: string;
  recipientPhone: string;
};

export type ReceiptLinkPreparation = ReceiptLinkPreparationResponse;

export interface TemplateMessageFormLayoutArgs {
  fields: ReactNode;
  messageCard: ReactNode;
  requiresRecipientName: boolean;
  deliveryMode: TemplateMessageDeliveryMode;
  serviceRecordLinkPreparation?: ServiceRecordLinkPreparation | null;
  /** Prepares a fresh link after the server refused the current one. */
  onServiceRecordLinkRejected?: () => void;
  receiptLinkPreparation?: ReceiptLinkPreparation | null;
  /** False while the branch-effective system template is loading or failed. */
  templateReady?: boolean;
}

export type TemplateMessageFormLayout = (args: TemplateMessageFormLayoutArgs) => ReactNode;

interface TemplateMessageFormFrameProps {
  dataComponent: string;
  className?: string;
  fields: ReactNode;
  fieldsLayout?: "grid" | "stack";
  messageCard: ReactNode;
  requiresRecipientName?: boolean;
  deliveryMode?: TemplateMessageDeliveryMode;
  serviceRecordLinkPreparation?: ServiceRecordLinkPreparation | null;
  onServiceRecordLinkRejected?: () => void;
  receiptLinkPreparation?: ReceiptLinkPreparation | null;
  templateReady?: boolean;
  renderLayout?: TemplateMessageFormLayout;
}

export function TemplateMessageFormFrame({
  dataComponent,
  className,
  fields,
  fieldsLayout = "grid",
  messageCard,
  requiresRecipientName = false,
  deliveryMode = "sms",
  serviceRecordLinkPreparation,
  onServiceRecordLinkRejected,
  receiptLinkPreparation,
  templateReady = true,
  renderLayout,
}: TemplateMessageFormFrameProps) {
  if (renderLayout) {
    return <>{renderLayout({
      fields,
      messageCard,
      requiresRecipientName,
      deliveryMode,
      serviceRecordLinkPreparation,
      onServiceRecordLinkRejected,
      receiptLinkPreparation,
      templateReady,
    })}</>;
  }

  return (
    <div data-component={dataComponent} className={cn("flex flex-col gap-4", className)}>
      {fields ? <TemplateFieldGrid layout={fieldsLayout}>{fields}</TemplateFieldGrid> : null}
      {messageCard}
    </div>
  );
}
