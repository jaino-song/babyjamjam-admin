"use client";

import { useLayoutEffect, useRef, useState } from "react";

import {
  DocumentJobFailurePopup,
  type DocumentJobFailurePopupProps,
} from "@/components/app/ui/DocumentJobFailurePopup";
import { useToasterClearance } from "@/components/app/ui/useToasterClearance";
import { cn } from "@/lib/utils";

export interface DocumentJobFailurePopupStackItem
  extends Omit<DocumentJobFailurePopupProps, "data-component"> {
  key: string;
}

export interface DocumentJobFailurePopupStackProps {
  items: readonly DocumentJobFailurePopupStackItem[];
  /** The collapse notice for popups beyond the visible limit; omitted when nothing is hidden. */
  overflow?: Omit<DocumentJobFailurePopupProps, "data-component"> | null;
  "data-component": string;
}

/**
 * Bottom-right region for failure popups, on any page. Its bottom offset follows the
 * measured height of the shared Toaster (plus an 8px gap), never below a floor that
 * clears the floating bottom navigation on phones, so none of the three overlap.
 */
export function DocumentJobFailurePopupStack({
  items,
  overflow,
  "data-component": dataComponent,
}: DocumentJobFailurePopupStackProps) {
  const visible = items.length > 0 || Boolean(overflow);
  const bottom = useToasterClearance(visible);
  const viewportRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState<boolean>();

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const cards = cardsRef.current;
    if (!viewport || !cards || typeof ResizeObserver === "undefined") return;

    const measure = () => setIsOverflowing(cards.offsetHeight > viewport.clientHeight);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(cards);
    return () => observer.disconnect();
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      ref={viewportRef}
      role="region"
      aria-label="전자문서 처리 실패 알림"
      data-component={dataComponent}
      data-slot="document-job-failure-popup-stack"
      data-source-component="DocumentJobFailurePopupStack"
      tabIndex={isOverflowing ? 0 : undefined}
      style={{ bottom, maxHeight: `calc(100dvh - ${bottom}px)` }}
      className={cn(
        // Extend the clip area sideways for shadows while keeping the cards aligned.
        "pointer-events-none fixed inset-x-4 z-[1000] box-content -mx-4 px-4 md:inset-x-auto md:right-6 md:-mx-6 md:w-[380px] md:px-6",
        isOverflowing !== false && "overflow-y-auto scroll-py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        // End gutters leave room for shadows and stay outside the measured card height.
        isOverflowing && "before:block before:h-6 after:block after:h-6",
      )}
    >
      <div ref={cardsRef} className="flex flex-col gap-2">
        {items.map(({ key, ...popup }, index) => (
          <DocumentJobFailurePopup
            key={key}
            {...popup}
            data-component={`${dataComponent}_item-${index}`}
          />
        ))}
        {overflow ? (
          <DocumentJobFailurePopup {...overflow} data-component={`${dataComponent}_overflow`} />
        ) : null}
      </div>
    </div>
  );
}
