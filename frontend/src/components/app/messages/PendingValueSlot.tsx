"use client";

import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const SOURCE_COMPONENT = "PendingValueSlot";

interface PendingValueSlotProps {
  /** While true the control keeps its place and only its value is covered by a skeleton. */
  pending: boolean;
  /** Accessible name announced for the waiting value, e.g. "규칙 이름을 불러오는 중". */
  label: string;
  /** Full data-component path of the slot, supplied by the owning organism. */
  dataComponent: string;
  /**
   * field: a titled field (label row + 38px control); the skeleton covers the control only.
   * inline: a small control (switch) wrapped as-is.
   */
  variant?: "field" | "inline";
  className?: string;
  children: ReactNode;
}

/**
 * Keeps one persistent wrapper around a control in every state. Pending only adds a skeleton over
 * the value part, so labels, siblings and borders never move when the value arrives.
 */
export function PendingValueSlot({
  pending,
  label,
  dataComponent,
  variant = "field",
  className,
  children,
}: PendingValueSlotProps) {
  return (
    <div
      data-component={dataComponent}
      data-slot="pending-value-slot"
      data-source-component={SOURCE_COMPONENT}
      data-pending={pending ? "" : undefined}
      aria-busy={pending || undefined}
      className={cn("relative min-w-0", variant === "inline" && "inline-flex", className)}
    >
      {children}
      {pending ? (
        <Skeleton
          data-component={`${dataComponent}_skeleton`}
          role="status"
          aria-label={label}
          className={cn(
            "pointer-events-none absolute bg-v3-dim-white",
            variant === "field"
              ? "inset-x-0 bottom-0 h-[calc(38px*var(--glint-ui-scale,1))] rounded-[12px]"
              : "inset-0 rounded-full",
          )}
        />
      ) : null}
    </div>
  );
}
