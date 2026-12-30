import { ButtonLoadingContent } from "@/components/ui/button";

interface NotificationTestSendButtonProps {
  /** Canonical data-component value for the button. */
  dataComponent: string;
  isPending: boolean;
  onSend: () => void;
}

export function NotificationTestSendButton({ dataComponent, isPending, onSend }: NotificationTestSendButtonProps) {
  return (
    <button
      type="button"
      data-component={dataComponent}
      data-slot="notification-action-pill"
      data-source-component="NotificationTestSendButton"
      className={`notification-action-pill${isPending ? " relative" : ""}`}
      aria-busy={isPending || undefined}
      data-loading={isPending ? "" : undefined}
      onClick={onSend}
      disabled={isPending}
    >
      <ButtonLoadingContent loading={isPending} loadingLabel="전송 중">발송</ButtonLoadingContent>
    </button>
  );
}
