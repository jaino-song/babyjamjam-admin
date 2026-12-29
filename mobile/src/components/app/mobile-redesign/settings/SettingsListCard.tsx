"use client";

import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

import { cn } from "@/lib/utils";
import styles from "./SettingsListCard.module.css";

const SETTINGS_LIST_CARD_SOURCE_COMPONENT = "SettingsListCard";
const SETTINGS_LIST_ITEM_SOURCE_COMPONENT = "SettingsListItem";
const SETTINGS_LIST_SKELETON_SOURCE_COMPONENT = "SettingsRowsSkeleton";

const SETTINGS_ROW_GEOMETRY_CLASS =
  "flex [min-block-size:var(--settings-row-min-block-size,calc(66px*var(--glint-ui-scale,1)))] w-full items-center gap-[calc(11px*var(--glint-ui-scale,1))] rounded-[calc(15px*var(--glint-ui-scale,1))] border-[calc(1px*var(--glint-ui-scale,1))] px-[calc(10px*var(--glint-ui-scale,1))] py-[calc(9px*var(--glint-ui-scale,1))]";

/**
 * Lifecycle of a list count. `pending` hides only the number (the unit stays), `unavailable`
 * marks a failed load so an unknown total is never shown as `0`. Leave it undefined for the
 * legacy behaviour where the caller already owns a settled count.
 */
export type SettingsCountState = "pending" | "unavailable" | "ready";

const SETTINGS_COUNT_SLOT_SOURCE_COMPONENT = "SettingsCountSlot";

export function SettingsCountSlot({
  "data-component": dataComponent,
  state,
  children,
}: {
  "data-component": string;
  state: SettingsCountState;
  children: ReactNode;
}): ReactElement {
  return (
    <span
      data-component={dataComponent}
      data-slot="count-value"
      data-source-component={SETTINGS_COUNT_SLOT_SOURCE_COMPONENT}
      data-state={state}
      className="relative inline-flex h-[1em] w-[7ch] shrink-0 items-center justify-center align-top leading-none tabular-nums"
    >
      {state === "pending" ? (
        <Skeleton
          data-component={`${dataComponent}_skeleton`}
          role="status"
          aria-label="개수를 불러오는 중"
          className="h-full w-[2ch] max-w-full rounded-[calc(3px*var(--glint-ui-scale,1))]"
        />
      ) : state === "unavailable" ? (
        <span aria-label="개수를 불러오지 못했어요">-</span>
      ) : (
        children
      )}
    </span>
  );
}

export interface SettingsListCardProps {
  "data-component": string;
  title: string;
  count: ReactNode;
  /** Opt in to a count that can wait for, or fail to load, its value. */
  countState?: SettingsCountState;
  countLabel?: string;
  subtitle: string;
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
  automationSettings?: ReactElement | "loading";
  children: ReactNode;
}

export function SettingsListCard({
  "data-component": dataComponent,
  title,
  count,
  countState,
  countLabel,
  subtitle,
  actionLabel,
  actionDisabled = false,
  onAction,
  automationSettings,
  children,
}: SettingsListCardProps): ReactElement {
  const sub = (suffix: string) => `${dataComponent}_${suffix}`;
  const isPrimitiveCount = typeof count === "number" || typeof count === "string";
  const isLabeledCount = Boolean(countLabel) && isPrimitiveCount;
  const isAutomationSettingsLoading = automationSettings === "loading";

  return (
    <section
      data-component={dataComponent}
      data-source-component={SETTINGS_LIST_CARD_SOURCE_COMPONENT}
      className="flex h-full min-h-0 flex-1 flex-col gap-[calc(18px*var(--glint-ui-scale,1))]"
    >
      <header
        data-component={sub("header")}
        data-slot={isLabeledCount ? "labeled-count-header" : undefined}
        className={cn(
          isLabeledCount ? styles.labeledCountHeader : "flex",
          "shrink-0 items-start justify-between gap-[calc(12px*var(--glint-ui-scale,1))]",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-[calc(6px*var(--glint-ui-scale,1))]">
          <span
            data-component={sub("header_title-row")}
            className="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
          >
            <h2
              data-component={sub("header_title-row_title")}
              className="text-[calc(1.05rem*var(--glint-ui-scale,1))] font-bold leading-[calc(1.4rem*var(--glint-ui-scale,1))] text-v3-dark"
            >
              {title}
            </h2>
            <span
              data-component={sub("header_title-row_count")}
              data-slot={isLabeledCount ? "labeled-count" : undefined}
              className={cn(
                "inline-flex items-center rounded-[calc(999px*var(--glint-ui-scale,1))] bg-v3-primary-light px-[calc(8px*var(--glint-ui-scale,1))] py-[calc(3px*var(--glint-ui-scale,1))] text-[calc(0.66rem*var(--glint-ui-scale,1))] font-bold leading-none text-v3-primary",
                isLabeledCount && styles.labeledCount,
              )}
            >
              {countLabel ? <span className="me-1">{countLabel}{" "}</span> : null}
              <span>
                {countState ? (
                  <SettingsCountSlot data-component={sub("header_title-row_count_value")} state={countState}>{count}</SettingsCountSlot>
                ) : count}
                {isPrimitiveCount ? "개" : null}
              </span>
            </span>
          </span>
          <span
            data-component={sub("header_subtitle")}
            className="text-[calc(0.72rem*var(--glint-ui-scale,1))] leading-[calc(1.05rem*var(--glint-ui-scale,1))] text-v3-text-muted"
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
            disabled={actionDisabled}
            onClick={onAction}
          >
            {actionLabel}
          </Button>
        ) : null}
      </header>

      <div
        data-component={sub("items")}
        className="scrollbar-hide flex min-h-0 flex-1 flex-col gap-[calc(6px*var(--glint-ui-scale,1))] overflow-y-auto overscroll-contain"
      >
        {automationSettings ? (
          <section
            data-component={sub("items_settings")}
            data-slot="automation-settings"
            className={cn(styles.automationSettings, "flex shrink-0 flex-col gap-[calc(6px*var(--glint-ui-scale,1))]")}
          >
            <h3 className="text-xs font-semibold text-v3-text-muted" data-component={sub("items_settings_title")}>
              설정
            </h3>
            {isAutomationSettingsLoading ? (
              <SettingsListRowsSkeleton data-component={sub("items_settings_loading")} rowCount={2} layout="automation-setting" />
            ) : automationSettings}
          </section>
        ) : null}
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
  /** Width the row reserves for a trailing control wider than the default switch; written out in full for Tailwind. */
  controlReserveClassName?: string;
  showChevron?: boolean;
  alignControls?: boolean;
  /** Let the subtitle wrap instead of truncating, for rows whose reserved control leaves it a narrow column. */
  wrapSubtitle?: boolean;
  layout?: "automation-rule";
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
  controlReserveClassName,
  showChevron = true,
  layout,
  alignControls = layout === "automation-rule",
  wrapSubtitle = false,
  dataAttributes,
}: SettingsListItemProps): ReactElement {
  const rowContent = (
    <>
      <span
        data-component={`${dataComponent}_icon`}
        className="flex h-[calc(42px*var(--glint-ui-scale,1))] w-[calc(42px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[calc(13px*var(--glint-ui-scale,1))] bg-v3-primary-light text-v3-primary"
        aria-hidden="true"
      >
        <Icon
          className="h-[calc(18px*var(--glint-ui-scale,1))] w-[calc(18px*var(--glint-ui-scale,1))]"
          strokeWidth={2.25}
        />
      </span>
      <span
        data-component={`${dataComponent}_copy`}
        className="flex min-w-0 flex-1 flex-col gap-[calc(3px*var(--glint-ui-scale,1))]"
      >
        <span
          data-component={`${dataComponent}_copy_title`}
          className={cn("text-[calc(0.82rem*var(--glint-ui-scale,1))] font-bold leading-[calc(1.1rem*var(--glint-ui-scale,1))] text-v3-dark", alignControls ? "[overflow-wrap:anywhere]" : "truncate")}
        >
          {title}
        </span>
        <span
          data-component={`${dataComponent}_copy_subtitle`}
          className={cn("text-[calc(0.68rem*var(--glint-ui-scale,1))] leading-[calc(0.95rem*var(--glint-ui-scale,1))] text-v3-text-muted", alignControls || wrapSubtitle ? "[overflow-wrap:anywhere]" : "truncate")}
        >
          {subtitle}
        </span>
      </span>
      <span
        data-component={`${dataComponent}_trailing`}
        className="flex shrink-0 items-center gap-[calc(8px*var(--glint-ui-scale,1))]"
      >
        {control || layout === "automation-rule" ? (
          <span
            className={cn("h-[calc(23.4px*var(--glint-ui-scale,1))]", controlReserveClassName ?? "w-[calc(41.4px*var(--glint-ui-scale,1))]")}
            aria-hidden="true"
          />
        ) : null}
        {showChevron ? (
          <ChevronRight
            data-component={`${dataComponent}_trailing_chevron`}
            data-slot="settings-row-chevron"
            className="h-[calc(16px*var(--glint-ui-scale,1))] w-[calc(16px*var(--glint-ui-scale,1))] text-v3-text-muted"
            strokeWidth={2.25}
            aria-hidden="true"
          />
        ) : alignControls ? (
          <span
            data-component={`${dataComponent}_trailing_chevron`}
            data-slot="settings-row-chevron"
            className="size-[calc(16px*var(--glint-ui-scale,1))]"
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );
  const rowClassName = cn(
    SETTINGS_ROW_GEOMETRY_CLASS,
    alignControls && styles.settingsRowLayout,
    layout === "automation-rule" && styles.automationRule,
    "text-left outline-none transition-colors focus-visible:border-v3-primary/45 focus-visible:ring-[calc(3px*var(--glint-ui-scale,1))] focus-visible:ring-v3-primary/10 disabled:cursor-default disabled:opacity-100",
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
      className={cn("relative", layout === "automation-rule" && "shrink-0")}
      {...dataAttributes}
    >
      {onSelect ? (
        <button
          data-component={`${dataComponent}_button`}
          type="button"
          aria-label={ariaLabel ?? `${title} 설정`}
          aria-current={isSelected ? "true" : undefined}
          data-slot={alignControls ? "settings-row-layout" : undefined}
          disabled={isDisabled}
          className={rowClassName}
          onClick={onSelect}
        >
          {rowContent}
        </button>
      ) : (
        <div data-component={`${dataComponent}_content`} data-slot={alignControls ? "settings-row-layout" : undefined} className={rowClassName}>
          {rowContent}
        </div>
      )}
      {control ? (
        <span
          data-component={alignControls ? undefined : `${dataComponent}_trailing_control`}
          data-slot={alignControls ? "settings-row-control" : "settings-row-trailing-control"}
          className={alignControls ? styles.settingsRowControl : cn(styles.settingsRowTrailingControl, "absolute right-[calc(34px*var(--glint-ui-scale,1))] top-1/2 -translate-y-1/2")}
        >
          {control}
        </span>
      ) : null}
    </div>
  );
}

export function SettingsSwitchSkeleton({ "data-component": dataComponent, label, unavailable = false }: {
  "data-component": string;
  label: string;
  /** A failed load keeps the same box but is static and no longer announces a pending load. */
  unavailable?: boolean;
}): ReactElement {
  if (unavailable) {
    return (
      <span
        data-component={dataComponent}
        data-source-component="SettingsSwitchSkeleton"
        data-state="unavailable"
        role="img"
        aria-label={label}
        className="block h-[calc(23.4px*var(--glint-ui-scale,1))] w-[calc(41.4px*var(--glint-ui-scale,1))] rounded-full bg-[var(--skeleton-bg)] opacity-60"
      />
    );
  }
  return (
    <Skeleton
      data-component={dataComponent}
      data-source-component="SettingsSwitchSkeleton"
      role="status"
      aria-label={label}
      className="h-[calc(23.4px*var(--glint-ui-scale,1))] w-[calc(41.4px*var(--glint-ui-scale,1))] rounded-full"
    />
  );
}

export function SettingsListRowsSkeleton({
  "data-component": dataComponent,
  rowCount = 4,
  layout,
}: {
  "data-component": string;
  rowCount?: number;
  layout?: "automation-setting" | "automation-rule";
}): ReactElement {
  return (
    <>
      {Array.from({ length: rowCount }).map((_, index) => (
        <div key={`${dataComponent}-${index}`} className={cn("relative", layout && "shrink-0")} aria-hidden="true">
          <div
            data-component={`${dataComponent}_${layout === "automation-setting" ? `row-${index + 1}` : "row"}`}
            data-slot={layout ? "settings-row-layout" : undefined}
            data-source-component={SETTINGS_LIST_SKELETON_SOURCE_COMPONENT}
            className={cn(
              SETTINGS_ROW_GEOMETRY_CLASS,
              layout && styles.settingsRowLayout,
              layout === "automation-rule" && styles.automationRule,
              "border-transparent",
            )}
          >
            <span className="skeleton-base h-[calc(42px*var(--glint-ui-scale,1))] w-[calc(42px*var(--glint-ui-scale,1))] shrink-0 rounded-[calc(13px*var(--glint-ui-scale,1))]" />
            <span className="flex min-w-0 flex-1 flex-col gap-[calc(3px*var(--glint-ui-scale,1))]">
              <span className={cn("skeleton-base h-[calc(1.1rem*var(--glint-ui-scale,1))] w-[calc(118px*var(--glint-ui-scale,1))] rounded-[calc(4px*var(--glint-ui-scale,1))]", layout && "max-w-full")} />
              <span className={cn("skeleton-base h-[calc(0.95rem*var(--glint-ui-scale,1))] w-[calc(150px*var(--glint-ui-scale,1))] rounded-[calc(4px*var(--glint-ui-scale,1))]", layout && "max-w-full")} />
            </span>
            {layout !== "automation-setting" ? (
              <span className="flex shrink-0 items-center gap-[calc(8px*var(--glint-ui-scale,1))]">
                <span className="skeleton-base h-[calc(23.4px*var(--glint-ui-scale,1))] w-[calc(41.4px*var(--glint-ui-scale,1))] rounded-full" />
                <span className="skeleton-base h-[calc(16px*var(--glint-ui-scale,1))] w-[calc(16px*var(--glint-ui-scale,1))] rounded-[calc(4px*var(--glint-ui-scale,1))]" />
              </span>
            ) : null}
          </div>
        </div>
      ))}
    </>
  );
}
