"use client";

import type { ReactElement, ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";

import styles from "./PendingControl.module.css";

interface PendingControlProps {
  "data-component": string;
  /** True while the control's value is still unknown. The control itself stays mounted and locked by the caller. */
  pending: boolean;
  /** "value": a short bar where the text sits. "selection": hides the toggle's selected state until it is known. */
  kind?: "value" | "selection";
  children: ReactNode;
}

/**
 * One persistent frame around a form control. While its value is unknown only a skeleton is drawn over the
 * value area: the control's own border, size and position never change, so resolving moves nothing.
 */
export function PendingControl({
  "data-component": dataComponent,
  pending,
  kind = "value",
  children,
}: PendingControlProps): ReactElement {
  return (
    <div
      data-component={dataComponent}
      data-slot="pending-control"
      data-pending={pending ? kind : undefined}
      aria-busy={pending || undefined}
      // A toggle with no known side must not announce its default as chosen, nor take focus.
      inert={pending && kind === "selection" ? true : undefined}
      className={styles.pendingControl}
    >
      {children}
      {pending && kind === "value" ? (
        <Skeleton
          aria-hidden="true"
          data-component={`${dataComponent}_skeleton`}
          data-slot="pending-value-skeleton"
          className={styles.valueSkeleton}
        />
      ) : null}
    </div>
  );
}

/** The card heading's text slot while the customer type is unknown, one text line tall like the heading. */
export function PendingTitle({ "data-component": dataComponent }: { "data-component": string }): ReactElement {
  return (
    <Skeleton
      aria-hidden="true"
      data-component={dataComponent}
      data-slot="pending-title-skeleton"
      className={styles.titleSkeleton}
    />
  );
}
