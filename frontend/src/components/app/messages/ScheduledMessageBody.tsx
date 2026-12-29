"use client";

import { MsgField } from "@/components/app/messages/templates/MsgField";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Skeleton } from "@/components/ui/skeleton";
import type { ScheduledJobMessageBodyState } from "@/components/app/messages/useScheduledJobMessageBody";

const SOURCE_COMPONENT = "ScheduledMessageBody";

export const SCHEDULED_BODY_UNSUPPORTED_COPY = "이 유형의 예약 발송은 메시지 본문을 미리 볼 수 없어요.";
export const SCHEDULED_BODY_FAILED_COPY = "예약 발송 메시지 본문을 불러오지 못했어요";

/**
 * The 메시지 내용 field of a scheduled job. One persistent frame (the same read-only field the
 * loaded body uses) stays mounted in every state, so the label, field box and surrounding card
 * never move; only the value waits (skeleton lines), fails (retry) or is unsupported (note).
 */
export function ScheduledMessageBody({
  state,
  dataComponent,
}: {
  state: ScheduledJobMessageBodyState;
  /** Full data-component path of the direct parent; this body appends `_message-body`. */
  dataComponent: string;
}) {
  const base = `${dataComponent}_message-body`;
  const isReady = state.status === "ready";

  return (
    <div
      data-component={base}
      data-slot="scheduled-message-body"
      data-source-component={SOURCE_COMPONENT}
      data-state={state.status}
      aria-busy={state.status === "pending" || undefined}
      className="relative flex min-w-0 flex-1"
    >
      <MsgField label="메시지 내용" dataComponent={`${base}_field`} value={isReady ? state.body : ""} />

      {state.status === "pending" ? (
        <div
          data-component={`${base}_skeleton`}
          data-slot="scheduled-message-body-skeleton"
          role="status"
          aria-label="예약 발송 메시지 본문을 불러오는 중"
          className="pointer-events-none absolute inset-x-0 top-[calc(7px*var(--glint-ui-scale,1))] flex flex-col gap-[calc(14px*var(--glint-ui-scale,1))]"
        >
          <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-[92%] bg-v3-dim-white" />
          <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-[78%] bg-v3-dim-white" />
          <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-[64%] bg-v3-dim-white" />
        </div>
      ) : null}

      {state.status === "failed" ? (
        <QueryErrorState
          dataComponent={`${base}_error`}
          size="inline"
          title={SCHEDULED_BODY_FAILED_COPY}
          onRetry={state.retry}
          isRetrying={state.isRetrying}
          className="absolute inset-x-0 top-0 bg-white"
        />
      ) : null}

      {state.status === "unsupported" ? (
        <p
          data-component={`${base}_unsupported`}
          data-slot="scheduled-message-body-unsupported"
          role="status"
          className="pointer-events-none absolute inset-x-0 top-0 py-2 text-[0.8rem] text-v3-text-muted"
        >
          {SCHEDULED_BODY_UNSUPPORTED_COPY}
        </p>
      ) : null}
    </div>
  );
}
