"use client";

import { ShieldAlert, UserX } from "lucide-react";

import { DetailEmptyState } from "@/components/app/v3";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";

/** What a requested client's detail frame says while the client itself is not available. */
export type ClientDetailUnresolvedState = "pending" | "error" | "denied" | "missing";

export interface ClientDetailUnresolved {
  state: ClientDetailUnresolvedState;
  /** The requested client, so the frame keeps its identity when the client resolves. */
  clientId: number;
  onRetry: () => void;
  isRetrying: boolean;
}

const TERMINAL_COPY = {
  denied: { icon: ShieldAlert, message: "이 고객 정보를 볼 수 있는 권한이 없습니다", role: "alert" },
  missing: { icon: UserX, message: "현재 지점에서 일치하는 고객을 찾을 수 없습니다", role: "status" },
} as const;

/** The detail body for a failed or definite answer; a pending client shows the frame itself instead. */
export function ClientDetailUnresolvedContent({
  unresolved,
  dataComponentPrefix,
}: {
  unresolved: ClientDetailUnresolved;
  dataComponentPrefix: string;
}) {
  const { state } = unresolved;
  if (state === "pending") return null;
  if (state === "error") {
    return (
      <QueryErrorState
        dataComponent={`${dataComponentPrefix}_load-error`}
        title="고객 정보를 불러오지 못했습니다"
        description="잠시 후 다시 시도해 주세요."
        onRetry={unresolved.onRetry}
        isRetrying={unresolved.isRetrying}
      />
    );
  }
  const copy = TERMINAL_COPY[state];
  return (
    <div
      role={copy.role}
      data-component={`${dataComponentPrefix}_${state}`}
      data-slot="client-unresolved"
      data-state={state}
      data-source-component="ClientDetailUnresolvedContent"
      className="flex min-h-full flex-1"
    >
      <DetailEmptyState icon={copy.icon} message={copy.message} />
    </div>
  );
}
