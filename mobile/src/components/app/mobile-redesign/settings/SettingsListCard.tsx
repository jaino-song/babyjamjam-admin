"use client";

import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { cn } from "@/lib/utils";

const SETTINGS_LIST_CARD_SOURCE_COMPONENT = "SettingsListCard";
const SETTINGS_LIST_ITEM_SOURCE_COMPONENT = "SettingsListItem";
const SETTINGS_LIST_SKELETON_SOURCE_COMPONENT = "SettingsRowsSkeleton";

const SETTINGS_ROW_GEOMETRY_CLASS =
  "flex min-h-[66px] w-full items-center gap-[11px] rounded-[15px] border-[1px] px-[10px] py-[9px]";

export interface SettingsListCardProps {
  "data-component": string;
  title: string;
  count: number | string;
  subtitle: string;
  actionLabel?: string;
  onAction?: () => void;
  children: ReactNode;
}

export function SettingsListCard({
  "data-component": dataComponent,
  title,
  count,
  subtitle,
  actionLabel,
  onAction,
  children,
}: SettingsListCardProps): ReactElement {
  const sub = (suffix: string) => `${dataComponent}_${suffix}`;

  return (
    <section
      data-component={dataComponent}
      data-source-component={SETTINGS_LIST_CARD_SOURCE_COMPONENT}
      className="flex h-full min-h-0 flex-1 flex-col gap-[18px]"
    >
      <header
        data-component={sub("header")}
        className="flex shrink-0 items-start justify-between gap-[12px]"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-[6px]">
          <span
            data-component={sub("header_title-row")}
            className="flex items-center gap-[8px]"
          >
            <h2
              data-component={sub("header_title-row_title")}
              className="text-[1.05rem] font-bold leading-[1.4rem] text-v3-dark"
            >
              {title}
            </h2>
            <span
              data-component={sub("header_title-row_count")}
              className="inline-flex items-center rounded-[999px] bg-v3-primary-light px-[8px] py-[3px] text-[0.66rem] font-bold leading-none text-v3-primary"
            >
              {count}개
            </span>
          </span>
          <span
            data-component={sub("header_subtitle")}
            className="text-[0.72rem] leading-[1.05rem] text-v3-text-muted"
          >
            {subtitle}
          </span>
        </span>
        {actionLabel && onAction ? (
          <Button
            data-component={sub("header_action")}
            type="button"
            variant="v3-soft"
            size="default"
            className="shrink-0"
            onClick={onAction}
          >
            {actionLabel}
          </Button>
        ) : null}
      </header>

      <div
        data-component={sub("items")}
        className="scrollbar-hide flex min-h-0 flex-1 flex-col gap-[6px] overflow-y-auto overscroll-contain"
      >
        {children}
      </div>
    </section>
  );
}

export interface SettingsListItemProps {
  "data-component": string;
  icon: LucideIcon;
  title: string;
  subtitle: ReactNode;
  /** Accessible action label for rows whose visible title is not an action description. */
  ariaLabel?: string;
  isSelected?: boolean;
  onSelect?: () => void;
  isDisabled?: boolean;
  control?: ReactNode;
  showChevron?: boolean;
  dataAttributes?: Record<`data-${string}`, string>;
}

export function SettingsListItem({
  "data-component": dataComponent,
  icon: Icon,
  title,
  subtitle,
  ariaLabel,
  isSelected = false,
  onSelect,
  isDisabled = false,
  control,
  showChevron = true,
  dataAttributes,
}: SettingsListItemProps): ReactElement {
  const rowContent = (
    <>
      <span
        data-component={`${dataComponent}_icon`}
        className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[13px] bg-v3-primary-light text-v3-primary"
        aria-hidden="true"
      >
        <Icon
          className="h-[18px] w-[18px]"
          strokeWidth={2.25}
        />
      </span>
      <span
        data-component={`${dataComponent}_copy`}
        className="flex min-w-0 flex-1 flex-col gap-[3px]"
      >
        <span
          data-component={`${dataComponent}_copy_title`}
          className="truncate text-[0.82rem] font-bold leading-[1.1rem] text-v3-dark"
        >
          {title}
        </span>
        <span
          data-component={`${dataComponent}_copy_subtitle`}
          className="truncate text-[0.68rem] leading-[0.95rem] text-v3-text-muted"
        >
          {subtitle}
        </span>
      </span>
      <span
        data-component={`${dataComponent}_trailing`}
        className="flex shrink-0 items-center gap-[8px]"
      >
        {control ? (
          <span
            className="h-[23.4px] w-[41.4px]"
            aria-hidden="true"
          />
        ) : null}
        {showChevron ? (
          <ChevronRight
            data-component={`${dataComponent}_trailing_chevron`}
            className="h-[16px] w-[16px] text-v3-text-muted"
            strokeWidth={2.25}
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );
  const rowClassName = cn(
    SETTINGS_ROW_GEOMETRY_CLASS,
    "text-left outline-none transition-colors focus-visible:border-v3-primary/45 focus-visible:ring-[3px] focus-visible:ring-v3-primary/10 disabled:cursor-default disabled:opacity-100",
    onSelect && !isDisabled && "cursor-pointer active:bg-v3-primary-light/65",
    isSelected
      ? "border-v3-primary/20 bg-v3-primary-light/45"
      : "border-transparent bg-transparent",
    onSelect && !isSelected && !isDisabled && "hover:bg-v3-primary-light/30",
  );

  return (
    <div
      data-component={dataComponent}
      data-source-component={SETTINGS_LIST_ITEM_SOURCE_COMPONENT}
      className="relative"
      {...dataAttributes}
    >
      {onSelect ? (
        <button
          data-component={`${dataComponent}_button`}
          type="button"
          aria-label={ariaLabel ?? `${title} 설정`}
          aria-current={isSelected ? "true" : undefined}
          disabled={isDisabled}
          className={rowClassName}
          onClick={onSelect}
        >
          {rowContent}
        </button>
      ) : (
        <div data-component={`${dataComponent}_content`} className={rowClassName}>
          {rowContent}
        </div>
      )}
      {control ? (
        <span
          data-component={`${dataComponent}_trailing_control`}
          className="absolute right-[34px] top-1/2 -translate-y-1/2"
        >
          {control}
        </span>
      ) : null}
    </div>
  );
}

export function SettingsListRowsSkeleton({
  "data-component": dataComponent,
  rowCount = 4,
}: {
  "data-component": string;
  rowCount?: number;
}): ReactElement {
  return (
    <>
      {Array.from({ length: rowCount }).map((_, index) => (
        <div key={`${dataComponent}-${index}`} className="relative" aria-hidden="true">
          <div
            data-component={`${dataComponent}_row`}
            data-source-component={SETTINGS_LIST_SKELETON_SOURCE_COMPONENT}
            className={cn(SETTINGS_ROW_GEOMETRY_CLASS, "border-transparent")}
          >
            <span className="skeleton-base h-[42px] w-[42px] shrink-0 rounded-[13px]" />
            <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
              <span className="skeleton-base h-[1.1rem] w-[118px] rounded-[4px]" />
              <span className="skeleton-base h-[0.95rem] w-[150px] rounded-[4px]" />
            </span>
            <span className="flex shrink-0 items-center gap-[8px]">
              <span className="skeleton-base h-[23.4px] w-[41.4px] rounded-full" />
              <span className="skeleton-base h-[16px] w-[16px] rounded-[4px]" />
            </span>
          </div>
        </div>
      ))}
    </>
  );
}
