"use client";

import React, { useRef, useEffect } from "react";
import { Loader2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { SelectableItemFrame } from "@/components/ui/selectable-item";
import { cn } from "@/lib/utils";

type SlotClassNameArgs<T> = { index: number; item: T | null; isLoading: boolean };
type SlotVariant = "unstyled" | "card" | "job";
type SlotState = {
  isActive?: boolean;
  isEmphasized?: boolean;
  isInteractive?: boolean;
};

export interface AnimatedSlotListProps<T> {
  "data-component"?: string;
  /** Number of slots to render. If not provided, shows all items (unlimited). */
  count?: number;
  items?: readonly T[] | null;
  isLoading: boolean;
  /** Number of skeleton slots to show while loading (only used when count is not provided). Default: 4 */
  loadingCount?: number;
  /** Number of skeleton slots to append while fetching more. Defaults to 0 to avoid reserving empty list space. */
  fetchingMoreCount?: number;
  className?: string;
  itemDataComponent?: string;
  itemVariant?: SlotVariant;
  size?: "full" | "compact";
  getSlotProps?: (args: SlotClassNameArgs<T>) => { "aria-label"?: string; "data-slot"?: string; "data-component"?: string };
  hideEmptySlots?: boolean;
  getSlotState?: (args: SlotClassNameArgs<T>) => SlotState;
  slotClassName?: string | ((args: SlotClassNameArgs<T>) => string);
  onSlotClick?: (item: T, index: number, element: HTMLElement) => void;
  getItemKey?: (item: T, index: number) => string;
  /** Optional server-owned section header; absent metadata keeps a flat list. */
  getItemGroup?: (item: T) => { id: string; label: string } | undefined;
  render: (args: { index: number; item: T | null; isLoading: boolean }) => React.ReactNode;

  /** Whether there are more items to load */
  hasMore?: boolean;
  /** Called when sentinel becomes visible */
  onLoadMore?: () => void;
  /** True when fetching more items */
  isFetchingMore?: boolean;
}

export function AnimatedSlotList<T>({
  "data-component": dataComponent,
  count,
  items,
  isLoading,
  loadingCount = 4,
  fetchingMoreCount,
  className,
  itemDataComponent,
  itemVariant = "card",
  size = "full",
  getSlotProps,
  hideEmptySlots = true,
  getSlotState,
  slotClassName,
  onSlotClick,
  getItemKey,
  getItemGroup,
  render,
  hasMore = false,
  onLoadMore,
  isFetchingMore = false,
}: AnimatedSlotListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreTriggeredRef = useRef(false);

  const itemsLength = items?.length ?? 0;
  const effectiveFetchingMoreCount = fetchingMoreCount ?? 0;
  const slotCount: number =
    count !== undefined
      ? count
      : isLoading
        ? loadingCount
        : itemsLength + (isFetchingMore ? effectiveFetchingMoreCount : 0);

  useEffect(() => {
    loadMoreTriggeredRef.current = false;
  }, [itemsLength, hasMore, isFetchingMore]);

  useEffect(() => {
    if (!hasMore || !onLoadMore || isFetchingMore) return;

    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const panelContent = sentinel.closest('[data-slot="list-panel-content"]');
    const root = panelContent instanceof HTMLElement ? panelContent : null;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting || loadMoreTriggeredRef.current) return;

        loadMoreTriggeredRef.current = true;
        onLoadMore();
      },
      {
        root,
        rootMargin: "200px 0px",
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore, isFetchingMore]);

  return (
    <div
      ref={listRef}
      data-component={dataComponent}
      data-slot="animated-slot-list"
      data-source-component="AnimatedSlotList"
      className={cn("relative -mx-2 flex flex-col gap-2 px-2", className)}
    >
      {Array.from({ length: slotCount }, (_, index) => {
        const isAppendLoadingSlot = !isLoading && isFetchingMore && index >= itemsLength;
        const isSlotLoading = isLoading || isAppendLoadingSlot;
        const item = !isSlotLoading ? (items?.[index] ?? null) : null;
        const slotArgs = { index, item, isLoading: isSlotLoading };

        const slotState = getSlotState?.(slotArgs) ?? {};
        const isInteractive =
          slotState.isInteractive ?? Boolean(!isSlotLoading && item && onSlotClick);
        const variantClassName =
          itemVariant !== "unstyled"
            ? cn(
                "flex items-center gap-[calc(12px*var(--glint-ui-scale,1))] overflow-hidden text-left duration-200 [&>*:only-child]:w-full",
                size === "compact"
                  ? "h-auto rounded-[calc(16px*var(--glint-ui-scale,1))] px-[calc(14px*var(--glint-ui-scale,1))] py-[calc(10px*var(--glint-ui-scale,1))]"
                  : "h-[calc(94px*var(--glint-ui-scale,1))] rounded-[18px] p-[calc(16px*var(--glint-ui-scale,1))]",
                itemVariant === "job" && "hover:bg-v3-primary-light/55",
                itemVariant === "job" && slotState.isEmphasized && "bg-v3-primary-light/20",
                isInteractive && "cursor-pointer"
              )
            : "";

        const computedSlotClassName =
          typeof slotClassName === "function"
            ? slotClassName(slotArgs)
            : slotClassName ?? "";

        const shouldHide = hideEmptySlots && !isSlotLoading && !item;
        const slotKey =
          !isSlotLoading && item && getItemKey
            ? getItemKey(item, index)
            : `slot-${index}`;

        const isCardSkeleton = isSlotLoading && itemVariant !== "unstyled";

        const handleClick =
          isInteractive && !isSlotLoading && item && onSlotClick
            ? (element: HTMLDivElement, event?: React.MouseEvent<HTMLDivElement>) => {
                if (event?.defaultPrevented) return;
                if (event && event.target instanceof Element) {
                  const interactiveAncestor = event.target.closest(
                    'button, input, select, textarea, a[href], label, summary, [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="radio"], [role="textbox"], [role="combobox"], [contenteditable="true"], [contenteditable=""]'
                  );
                  if (
                    interactiveAncestor &&
                    interactiveAncestor !== event.currentTarget &&
                    event.currentTarget.contains(interactiveAncestor)
                  ) return;
                }
                onSlotClick(item, index, element);
              }
            : undefined;

        const slot = (
          <div
            data-component={itemDataComponent}
            data-slot="animated-slot-list-item"
            data-state={isSlotLoading ? "loading" : undefined}
            data-selected={isSlotLoading ? undefined : slotState.isActive}
            className={cn(
              variantClassName,
              computedSlotClassName,
              shouldHide && "hidden"
            )}
            style={itemVariant === "job" ? { "--v3-selectable-border": "214 20% 92%" } as React.CSSProperties : undefined}
            {...(isCardSkeleton ? undefined : getSlotProps?.(slotArgs))}
            onClick={handleClick ? event => handleClick(event.currentTarget, event) : undefined}
            {...(isInteractive && handleClick
              ? {
                  role: "button" as const,
                  tabIndex: 0,
                  "aria-pressed":
                    slotState.isActive === undefined ? undefined : Boolean(slotState.isActive),
                  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
                    if (event.defaultPrevented || event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      if (event.key === " ") event.preventDefault();
                      handleClick(event.currentTarget);
                    }
                  },
                }
              : {})}
          >
            {isCardSkeleton ? (
              <div
                data-component={itemDataComponent ? `${itemDataComponent}_text-skeleton` : undefined}
                className="ml-[calc(56px*var(--glint-ui-scale,1))] w-[calc(220px*var(--glint-ui-scale,1))] max-w-full space-y-[calc(8px*var(--glint-ui-scale,1))]"
              >
                <Skeleton className="h-[calc(16px*var(--glint-ui-scale,1))] w-[calc(112px*var(--glint-ui-scale,1))] bg-v3-dim-white" />
                <Skeleton className="h-[calc(12px*var(--glint-ui-scale,1))] w-full bg-v3-dim-white" />
              </div>
            ) : render(slotArgs)}
          </div>
        );

        const groupItem = items?.[index];
        const group = groupItem ? getItemGroup?.(groupItem) : undefined;
        const previousItem = index > 0 ? items?.[index - 1] : undefined;
        const previousGroup = previousItem ? getItemGroup?.(previousItem) : undefined;
        const hasLeadingGroupSlot = index === 0 && !!getItemGroup && !shouldHide;
        const startsGroup = group && group.id !== previousGroup?.id && !shouldHide;

        return (
          <React.Fragment key={slotKey}>
            {startsGroup || hasLeadingGroupSlot ? (
              <div
                role={startsGroup ? "heading" : undefined}
                aria-level={startsGroup ? 3 : undefined}
                data-component={dataComponent ? `${dataComponent}_group-${group?.id ?? "first"}_heading` : undefined}
                data-slot="group-heading"
                aria-hidden={!startsGroup || undefined}
                className="min-h-9 px-2 pt-3 pb-1 text-sm leading-5 font-semibold text-v3-text-muted"
              >
                {!group && isLoading ? (
                  <div className="flex h-5 items-center">
                    <Skeleton className="h-3 w-20 bg-v3-dim-white" />
                  </div>
                ) : group?.label}
              </div>
            ) : null}
            {itemVariant !== "unstyled" ? (
              <SelectableItemFrame
                asChild
                isSelected={!isSlotLoading && Boolean(slotState.isActive)}
                isInteractive={!isSlotLoading && isInteractive}
              >
                {slot}
              </SelectableItemFrame>
            ) : slot}
          </React.Fragment>
        );
      })}

      {hasMore || isFetchingMore ? (
        <div
          ref={sentinelRef}
          data-component={dataComponent ? `${dataComponent}_fetch-more` : undefined}
          data-slot="fetch-more"
          className="relative flex h-8 shrink-0 items-center justify-center"
        >
          <div
            data-component={
              dataComponent ? `${dataComponent}_fetch-more_indicator` : undefined
            }
            data-slot="fetching-more-indicator"
            data-state={isFetchingMore ? "loading" : "idle"}
            role="status"
            aria-live="polite"
            aria-hidden={!isFetchingMore}
            hidden={!isFetchingMore}
            className="pointer-events-none flex items-center justify-center"
          >
            <span className={cn(isFetchingMore && "animate-spin motion-reduce:animate-none")}>
              <Loader2 className="h-5 w-5 text-v3-primary" aria-hidden="true" />
            </span>
            <span className="sr-only">목록을 더 불러오는 중</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
