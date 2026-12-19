"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ComponentProps, CSSProperties, ReactNode, RefObject } from "react";
import { ChevronDown, ChevronRight, FileCheck2, type LucideIcon } from "lucide-react";

import { PeriodMismatchIndicator } from "@/components/app/ui/period-mismatch-indicator";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { ListCardBody } from "./ListCardBody";
import { ListCardHeader } from "./ListCardHeader";
import { ListCardLoadMore } from "./ListCardLoadMore";
import type { ContractRow, ListRow, MenuGroup } from "./mockup-data";

const LIST_LOAD_MORE_BUTTON_SOURCE_COMPONENT = "ListLoadMoreButton";
const LIST_LOAD_MORE_SENTINEL_SOURCE_COMPONENT = "ListLoadMoreSentinel";
const LIST_COUNT_SKELETON_SOURCE_COMPONENT = "ListCountSkeleton";
const LIST_ROWS_SKELETON_SOURCE_COMPONENT = "ListRowsSkeleton";
const FILTER_PILLS_SOURCE_COMPONENT = "FilterPills";
const MOBILE_SECTION_NAV_SOURCE_COMPONENT = "MobileSectionNav";
const LIST_CARD_SOURCE_COMPONENT = "ListCard";
const SECTIONED_LIST_SOURCE_COMPONENT = "SectionedList";
const LIST_ITEM_ROW_SOURCE_COMPONENT = "ListItemRow";
const CONTRACT_LIST_SOURCE_COMPONENT = "ContractList";
/** Keeps the default load-more button inert when the caller wired no handler. */
const NOOP = () => {};
export function ListLoadMoreButton({
  "data-component": dataComponent,
  onLoadMore,
  isLoading = false,
}: {
  "data-component": string;
  onLoadMore: () => void;
  /** True while the next page is being fetched. Disables the button and swaps the affordance for a spinner. */
  isLoading?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onLoadMore}
      disabled={isLoading}
      aria-busy={isLoading}
      className={cn(
        "flex min-h-[44px] min-w-[44px] flex-col items-center justify-center gap-0.5 text-v3-primary",
        isLoading ? "cursor-default" : "peek-bounce"
      )}
      data-component={dataComponent}
      data-source-component={LIST_LOAD_MORE_BUTTON_SOURCE_COMPONENT}
      aria-label="더 많은 항목 불러오기"
    >
      {isLoading ? (
        <Spinner size="sm" data-component={`${dataComponent}_spinner`} />
      ) : (
        <>
          <span className="text-[0.78rem] font-bold">탭하여 더보기</span>
          <ChevronDown size={20} strokeWidth={2.5} />
        </>
      )}
    </button>
  );
}

export function ListLoadMoreSentinel({
  "data-component": dataComponent,
  sentinelRef,
  isLoading = false,
}: {
  "data-component": string;
  sentinelRef: RefObject<HTMLDivElement | null>;
  /** True while the next page is being fetched. Renders a visible spinner instead of the invisible trigger div. */
  isLoading?: boolean;
}) {
  if (isLoading) {
    return (
      <div
        ref={sentinelRef}
        role="status"
        aria-label="더 많은 항목 불러오는 중"
        className="flex min-h-[44px] items-center justify-center py-2 text-v3-primary"
        data-component={dataComponent}
        data-source-component={LIST_LOAD_MORE_SENTINEL_SOURCE_COMPONENT}
      >
        <Spinner size="sm" data-component={`${dataComponent}_spinner`} />
      </div>
    );
  }

  return (
    <div
      ref={sentinelRef}
      className="h-1"
      aria-hidden="true"
      data-component={dataComponent}
      data-source-component={LIST_LOAD_MORE_SENTINEL_SOURCE_COMPONENT}
    />
  );
}

export function ListCountSkeleton({
  "data-component": dataComponent,
}: {
  "data-component": string;
}) {
  return (
    <span
      className="inline-block h-[0.7rem] w-7 animate-pulse rounded-full bg-v3-dim-white align-middle"
      data-component={dataComponent}
      data-source-component={LIST_COUNT_SKELETON_SOURCE_COMPONENT}
    />
  );
}

export function ListRowsSkeleton({
  "data-component": dataComponent,
  rowCount = 6,
  rightLines = 1,
  left,
  metaClassName,
  groupHeader = false,
  variantHeader = false,
}: {
  "data-component": string;
  rowCount?: number;
  /**
   * How many stacked placeholders the trailing column gets. It drives the row
   * height, so it has to match what the loaded row puts there or the list
   * reflows when the data lands. One is right for a lone badge or chevron;
   * pass 2 where a badge sits above a timestamp.
   */
  rightLines?: 1 | 2;
  /**
   * Mirrors a page-specific leading column (e.g. prices' 42px duration
   * badge). It drives the row height on those rows, so it has to match the
   * loaded element or the list reflows when the data lands. Defaults to the
   * 34px list avatar.
   */
  left?: ReactNode;
  /**
   * Extra class for the meta placeholder line, mirroring page-specific meta
   * rules (e.g. `price-row-meta`'s margin) that change the info column height.
   * It replaces `.list-meta` exactly like the loaded row does, so both states
   * are styled from the same class set.
   */
  metaClassName?: string;
  /**
   * Prices-style grouped body: wraps the rows in the same
   * `.variant-block > .section-block` pair the loaded page renders and
   * reserves the group header slot (`.section-header`) above the first row.
   * Without it the loaded group headers push the whole list down ~74px.
   */
  groupHeader?: boolean;
  /**
   * Reserves the sticky variant header (`.section-header-variant`) as well;
   * implies `groupHeader`. The loaded prices page omits the variant header
   * while a type filter is active, so callers pass the current filter state.
   */
  variantHeader?: boolean;
}) {
  // These display:contents children are flex items in the bounded list scroller.
  // Preserve their content height instead of compressing the loading rows to fit.
  const rows = Array.from({ length: rowCount }).map((_, index) => (
    <div
      key={`${dataComponent}-skeleton-${index}`}
      className="list-item shrink-0"
      data-component={`${dataComponent}_row`}
      aria-hidden="true"
      style={{ animationDelay: `${Math.min(index, 4) * 40}ms` }}
    >
      {left ?? (
        <Skeleton className="list-avatar rounded-full bg-v3-dim-white animate-pulse" />
      )}
      <div
        className="list-info flex flex-col"
        data-component={`${dataComponent}_row_info`}
      >
        {/* The placeholders reuse the real text elements (`.list-name`,
            `.list-meta`) with invisible copy so the line boxes — and the
            row height — match the loaded row on every page; only the
            paint is replaced. Fixed bar heights would drift with each
            page's font-size/line-height overrides. */}
        <div className="list-name">
          <span className="invisible">이름</span>
          <Skeleton className="inline-block h-[0.8em] w-20 bg-v3-dim-white animate-pulse" />
        </div>
        <div className={metaClassName ?? "list-meta"}>
          <span className="invisible">정보</span>
          <Skeleton className="inline-block h-[0.65em] w-32 bg-v3-dim-white animate-pulse" />
        </div>
      </div>
      <div
        className="list-right"
        data-component={`${dataComponent}_row_right`}
      >
        <Skeleton className="h-6 w-14 rounded-full bg-v3-dim-white animate-pulse" />
        {/* 16px, not the 14px the timestamp actually renders at: the badge
            placeholder above is 24px against a real badge's 26px, so this
            makes the column add up to the same 43px and the rows stay put
            when the data arrives. */}
        {rightLines > 1 && (
          <Skeleton className="h-4 w-12 bg-v3-dim-white animate-pulse" />
        )}
      </div>
    </div>
  ));

  if (groupHeader || variantHeader) {
    // The header placeholders reuse the loaded headers' own classes with a
    // 1.5em-tall bar standing in for the label. In a flex header the bar is a
    // flex item exactly as tall as the loaded line box; in the block header it
    // is a block child, so the line-box strut cannot grow the box either way.
    return (
      <div
        className="variant-block"
        data-component={dataComponent}
        data-source-component={LIST_ROWS_SKELETON_SOURCE_COMPONENT}
      >
        {variantHeader && (
          <div
            className="section-header-variant"
            data-component={`${dataComponent}_variant_header`}
            aria-hidden="true"
          >
            <Skeleton className="h-[1.5em] w-12 bg-v3-dim-white animate-pulse" />
          </div>
        )}
        <div
          className="section-block"
          data-component={`${dataComponent}_section`}
        >
          <div
            className="section-header"
            data-component={`${dataComponent}_section_header`}
            aria-hidden="true"
          >
            <Skeleton className="h-[1.5em] w-10 bg-v3-dim-white animate-pulse" />
          </div>
          {rows}
        </div>
      </div>
    );
  }

  return (
    <div
      className="section-block"
      data-component={dataComponent}
      data-source-component={LIST_ROWS_SKELETON_SOURCE_COMPONENT}
    >
      {rows}
    </div>
  );
}

const avatarToneClass: Record<NonNullable<ListRow["avatarTone"]>, string> = {
  primary: "bg-v3-primary",
  green: "bg-v3-green",
  burgundy: "bg-v3-burgundy",
  orange: "bg-v3-orange",
  purple: "bg-v3-purple",
};

const badgeToneVariant: Record<ListRow["badgeTone"], NonNullable<ComponentProps<typeof StatusPill>["variant"]>> = {
  primary: "primary",
  green: "success",
  burgundy: "danger",
  orange: "warning",
  muted: "neutral",
};

const iconToneClass: Record<ContractRow["iconTone"], string> = {
  primary: "bg-v3-primary-light text-v3-primary",
  green: "bg-v3-green-light text-v3-green",
  muted: "bg-v3-dim-white text-v3-text-muted",
};

const menuToneClass: Record<MenuGroup["rows"][number]["tone"], string> = {
  primary: "bg-v3-primary-light",
  green: "bg-v3-green-light",
  burgundy: "bg-v3-burgundy-light",
  orange: "bg-v3-orange-light",
  purple: "bg-v3-purple-light",
  muted: "bg-v3-dim-white",
  gold: "bg-[hsl(50,100%,88%)]",
};

const menuIconStroke: Record<MenuGroup["rows"][number]["tone"], string> = {
  primary: "hsl(214,100%,34%)",
  green: "hsl(137,34%,31%)",
  burgundy: "hsl(355,36%,45%)",
  orange: "hsl(34,100%,55%)",
  purple: "hsl(267,50%,46%)",
  muted: "hsl(214,25%,28%)",
  gold: "hsl(45,70%,30%)",
};

type MobileMenuTone = MenuGroup["rows"][number]["tone"];
type MobileMenuIconComponent = MenuGroup["rows"][number]["icon"];

export function MobileMenuIcon({
  icon: Icon,
  tone,
}: {
  icon: MobileMenuIconComponent;
  tone: MobileMenuTone;
}) {
  return (
    <div className={`menu-icon ${menuToneClass[tone]}`}>
      <Icon size={18} strokeWidth={2.5} color={menuIconStroke[tone]} />
    </div>
  );
}

export function MobileMenuGroup({
  "data-component": dataComponent,
  title,
  children,
}: {
  "data-component": string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="menu-group" data-component={dataComponent}>
      <div className="menu-group-title">{title}</div>
      {children}
    </div>
  );
}

export function MobileMenuRow({
  "data-component": dataComponent,
  label,
  icon,
  tone,
  href,
  disabled = false,
  description,
  rightContent,
  className,
  children,
}: {
  "data-component": string;
  label: string;
  icon: MobileMenuIconComponent;
  tone: MobileMenuTone;
  href?: string;
  disabled?: boolean;
  description?: ReactNode;
  rightContent?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const rowClassName = [
    "menu-row",
    !href && !disabled ? "menu-row-static" : "",
    disabled ? "menu-row-disabled" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  const rowContent = (
    <>
      <MobileMenuIcon icon={icon} tone={tone} />
      <div className="menu-text">
        <div className="menu-label">{label}</div>
        {description ? <div className="menu-description">{description}</div> : null}
        {children}
      </div>
      {rightContent}
    </>
  );

  if (disabled) {
    return (
      <button
        type="button"
        className={rowClassName}
        data-component={dataComponent}
        disabled
      >
        {rowContent}
      </button>
    );
  }

  if (href) {
    return (
      <Link
        href={href}
        className={rowClassName}
        data-component={dataComponent}
      >
        {rowContent}
      </Link>
    );
  }

  return (
    <div className={rowClassName} data-component={dataComponent}>
      {rowContent}
    </div>
  );
}

export function Badge({
  "data-component": dataComponent,
  label,
  tone,
}: {
  "data-component"?: string;
  label: string;
  tone: ListRow["badgeTone"];
}) {
  return (
    <StatusPill data-component={dataComponent} variant={badgeToneVariant[tone]} size="sm">
      {label}
    </StatusPill>
  );
}

export function ListRowBadges({
  "data-component": dataComponent,
  badges,
}: {
  "data-component": string;
  badges: Array<{ label: string; tone: ListRow["badgeTone"] }>;
}) {
  const [primaryBadge, ...hiddenBadges] = badges;

  if (!primaryBadge) return null;

  return (
    <span
      className="list-row-badges"
      data-component={dataComponent}
    >
      <Badge data-component={`${dataComponent}_primary`} label={primaryBadge.label} tone={primaryBadge.tone} />
      {hiddenBadges.length > 0 && (
        <span
          className="list-row-badges-more"
          data-component={`${dataComponent}_more`}
        >
          +{hiddenBadges.length}
        </span>
      )}
    </span>
  );
}

type FilterPillItem = {
  label: string;
  count: ReactNode;
  active?: boolean;
  skeleton?: boolean;
};

export function FilterPills({
  "data-component": dataComponent,
  items,
  activeLabel: controlledActive,
  onChange,
}: {
  "data-component": string;
  items: FilterPillItem[];
  activeLabel?: string;
  onChange?: (label: string) => void;
}) {
  const initialActive = items.find((item) => item.active)?.label ?? items[0]?.label;
  const [uncontrolledActive, setUncontrolledActive] = useState(initialActive);
  const [hasRightOverflow, setHasRightOverflow] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const activeLabel = controlledActive ?? uncontrolledActive;
  const handleClick = (label: string) => {
    if (onChange) onChange(label);
    else setUncontrolledActive(label);
  };
  const updateOverflow = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;

    const remainingWidth = row.scrollWidth - row.clientWidth - row.scrollLeft;
    setHasRightOverflow(remainingWidth > 1);
  }, []);

  useEffect(() => {
    updateOverflow();

    const row = rowRef.current;
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(updateOverflow);
    if (row) resizeObserver?.observe(row);
    window.addEventListener("resize", updateOverflow);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateOverflow);
    };
  }, [items, updateOverflow]);

  return (
    <div
      ref={rowRef}
      className={`filter-row${hasRightOverflow ? " has-right-overflow" : ""}`}
      data-component={dataComponent}
      data-source-component={FILTER_PILLS_SOURCE_COMPONENT}
      onScroll={updateOverflow}
    >
      {items.map((item, index) => (
        item.skeleton ? (
          <button
            key={`skeleton-${item.label}-${index}`}
            type="button"
            className="filter-pill filter-pill-skeleton skeleton-base"
            data-component={`${dataComponent}_pill`}
            data-loading="true"
            aria-hidden="true"
            disabled
            tabIndex={-1}
          >
            <span className="filter-pill-skeleton-content">
              {item.label}
              <span className="filter-pill-skeleton-count">00</span>
            </span>
          </button>
        ) : (
          <button
            key={`${item.label}-${index}`}
            type="button"
            className={`filter-pill ${item.label === activeLabel ? "active" : ""}`}
            data-component={`${dataComponent}_pill`}
            aria-pressed={item.label === activeLabel}
            onClick={() => handleClick(item.label)}
          >
            {item.label} <span className="count">{item.count}</span>
          </button>
        )
      ))}
    </div>
  );
}

export interface MobileSectionNavItem<TId extends string = string> {
  id: TId;
  label: string;
  icon: LucideIcon;
  disabled?: boolean;
}

export function MobileSectionNav<TId extends string>({
  "data-component": dataComponent,
  sourceComponent = MOBILE_SECTION_NAV_SOURCE_COMPONENT,
  items,
  activeId,
  onSelect,
  ariaLabel = "페이지 섹션",
  isLoading = false,
  preserveDisabledActive = false,
}: {
  "data-component": string;
  /** @internal Zero-DOM wrapper identity; route callers must not override this. */
  sourceComponent?: typeof MOBILE_SECTION_NAV_SOURCE_COMPONENT | "MessageSectionNav";
  items: readonly MobileSectionNavItem<TId>[];
  activeId: TId;
  onSelect: (id: TId) => void;
  ariaLabel?: string;
  /** Keep the current route highlighted while a temporary approval gate disables navigation. */
  preserveDisabledActive?: boolean;
  /**
   * True while the owner is still resolving which sections are enabled. The
   * pills keep their real labels' footprint (hidden content) but pulse as
   * skeletons and stay non-interactive, so a not-yet-known disabled state is
   * never presented as enabled.
   */
  isLoading?: boolean;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      aria-busy={isLoading ? true : undefined}
      data-component={dataComponent}
      data-source-component={sourceComponent}
      data-mode="compact"
      className="-mx-[calc(14px*var(--glint-ui-scale,1))] shrink-0 overflow-x-auto px-[calc(14px*var(--glint-ui-scale,1))] scrollbar-hide"
    >
      <div className="flex gap-[calc(8px*var(--glint-ui-scale,1))] pb-[calc(8px*var(--glint-ui-scale,1))]">
        {items.map((item) => {
          const Icon = item.icon;

          if (isLoading) {
            return (
              <button
                key={item.id}
                type="button"
                aria-hidden="true"
                data-component={`${dataComponent}_item-skeleton`}
                data-loading="true"
                disabled
                tabIndex={-1}
                className="flex h-[calc(28px*var(--glint-ui-scale,1))] items-center gap-[calc(6px*var(--glint-ui-scale,1))] whitespace-nowrap rounded-full border border-[hsl(var(--v3-border))] px-[calc(12px*var(--glint-ui-scale,1))] py-0 text-[calc(0.72rem*var(--glint-ui-scale,1))] font-semibold skeleton-base disabled:pointer-events-none disabled:cursor-default"
              >
                <Icon
                  aria-hidden="true"
                  className="invisible h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))]"
                />
                <span className="invisible">{item.label}</span>
              </button>
            );
          }

          const isDisabled = item.disabled === true;
          const isActive = item.id === activeId && (!isDisabled || preserveDisabledActive);

          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isActive}
              disabled={isDisabled}
              onClick={isDisabled ? undefined : () => onSelect(item.id)}
              className={`flex h-[calc(28px*var(--glint-ui-scale,1))] items-center gap-[calc(6px*var(--glint-ui-scale,1))] whitespace-nowrap rounded-full border px-[calc(12px*var(--glint-ui-scale,1))] py-0 text-[calc(0.72rem*var(--glint-ui-scale,1))] font-semibold transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-v3-primary focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-default ${
                isActive
                  ? "border-[hsl(var(--v3-primary))] bg-[hsl(var(--v3-primary))] text-white"
                  : isDisabled
                  ? "border-[hsl(var(--v3-border))] bg-[hsl(var(--v3-dim-white))] text-[hsl(var(--v3-text-muted))] opacity-40"
                  : "border-[hsl(var(--v3-border))] bg-[hsl(var(--v3-bg))] text-[hsl(var(--v3-text-muted))]"
              }`}
            >
              <Icon
                aria-hidden="true"
                className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))]"
              />
              {item.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export function ListCard({
  "data-component": dataComponent,
  title,
  count,
  beforeCount,
  actionLabel,
  actionLoading,
  actionHref,
  actionIcon,
  actionType = "button",
  actionDisabled = false,
  onActionClick,
  filters,
  activeFilter,
  onFilterChange,
  beforeFilters,
  beforeScroll,
  scrollRef,
  loadMore,
  onLoadMore,
  isLoadingMore = false,
  className,
  children,
}: {
  "data-component": string;
  title: string;
  count?: ReactNode;
  beforeCount?: ReactNode;
  actionLabel?: string;
  actionLoading?: boolean;
  actionHref?: string;
  actionIcon?: ReactNode;
  actionType?: "button" | "submit";
  actionDisabled?: boolean;
  onActionClick?: () => void;
  filters: FilterPillItem[];
  activeFilter?: string;
  onFilterChange?: (label: string) => void;
  beforeFilters?: ReactNode;
  beforeScroll?: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
  /**
   * Load-more footer. `undefined`/`true` renders the default tap-to-load-more button,
   * `false`/`null` hides the footer, any other node renders as custom footer content.
   */
  loadMore?: ReactNode;
  /** Click handler for the default load-more button. Without it the button stays visible but inert. */
  onLoadMore?: () => void;
  /** True while the next page is loading — the default button disables and swaps to a spinner. */
  isLoadingMore?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [actionFeedback, setActionFeedback] = useState("");
  const handleActionClick = onActionClick ?? (actionType === "button" && actionLabel
    ? () => setActionFeedback(`${actionLabel.replace(/^\+\s*/, "")} 기능을 열었습니다.`)
    : undefined);

  const isLoadMoreHidden = loadMore === false || loadMore === null;
  const resolvedLoadMore = loadMore === undefined || loadMore === true ? (
    <ListLoadMoreButton
      data-component={`${dataComponent}_load-more_button`}
      onLoadMore={onLoadMore ?? NOOP}
      isLoading={isLoadingMore}
    />
  ) : (
    loadMore
  );

  return (
    <div
      className={cn("list-card pop-up flex flex-col gap-4", className)}
      data-component={dataComponent}
      data-source-component={LIST_CARD_SOURCE_COMPONENT}
    >
      <ListCardHeader
        data-component={`${dataComponent}_header`}
        title={title}
        count={count}
        beforeCount={beforeCount}
        actionLabel={actionLabel}
        actionLoading={actionLoading}
        actionHref={actionHref}
        actionIcon={actionIcon}
        actionType={actionType}
        actionDisabled={actionDisabled}
        onActionClick={handleActionClick}
      />
      {beforeFilters}
      {filters.length > 0 && (
        <FilterPills
          data-component={`${dataComponent}_filters`}
          items={filters}
          activeLabel={activeFilter}
          onChange={onFilterChange}
        />
      )}
      {actionFeedback && (
        <div
          className="action-feedback"
          role="status"
          data-component={`${dataComponent}_action-feedback`}
        >
          {actionFeedback}
        </div>
      )}
      {beforeScroll}
      <ListCardBody
        data-component={`${dataComponent}_body`}
        scrollRef={scrollRef}
      >
        {children}
      </ListCardBody>
      {!isLoadMoreHidden && (
        <ListCardLoadMore data-component={`${dataComponent}_load-more`}>
          {resolvedLoadMore}
        </ListCardLoadMore>
      )}
    </div>
  );
}

export function SectionedList<T = ListRow>({
  "data-component": dataComponent,
  sections,
  hideSectionHeader,
  renderRow,
}: {
  "data-component": string;
  sections: { title: string; rows: T[] }[];
  hideSectionHeader?: (section: { title: string; rows: T[] }) => boolean;
  renderRow?: (row: T, index: number, dataComponent: string) => ReactNode;
}) {
  return (
    <>
      {sections.map((section, sectionIndex) => (
        <div
          className="section-block"
          key={`${sectionIndex}-${section.title}`}
          data-slot="section-block"
          data-component={`${dataComponent}_section-${sectionIndex + 1}`}
          data-source-component={SECTIONED_LIST_SOURCE_COMPONENT}
        >
          {!hideSectionHeader?.(section) && (
            <div
              className="section-header"
              data-slot="section-header"
              data-component={`${dataComponent}_section-${sectionIndex + 1}_header`}
            >{section.title}</div>
          )}
          {section.rows.map((row, rowIndex) => (
            <Fragment key={renderRow ? rowIndex : `${section.title}-${(row as ListRow).name}`}>
              {renderRow ? renderRow(row, rowIndex, `${dataComponent}_section-${sectionIndex + 1}_row-${rowIndex + 1}`) : (
                <ClientLikeRow
                  data-component={`${dataComponent}_section-${sectionIndex + 1}_row-${rowIndex + 1}`}
                  row={row as ListRow}
                />
              )}
            </Fragment>
          ))}
        </div>
      ))}
    </>
  );
}

type ListItemRowProps = {
  "data-component": string;
  left: ReactNode;
  name: ReactNode;
  meta?: ReactNode;
  metaClassName?: string;
  right?: ReactNode;
  onClick?: () => void;
  className?: string;
  style?: CSSProperties;
};

export function ListItemRow({
  "data-component": dataComponent,
  left,
  name,
  meta,
  metaClassName = "list-meta",
  right,
  onClick,
  className,
  style,
}: ListItemRowProps) {
  const rootClass = className ? `list-item ${className}` : "list-item";
  return (
    <button
      type="button"
      className={rootClass}
      data-component={dataComponent}
      data-source-component={LIST_ITEM_ROW_SOURCE_COMPONENT}
      onClick={onClick}
      style={style}
    >
      {left}
      <div className="list-info flex flex-col">
        <div className="list-name">{name}</div>
        {meta !== undefined && <div className={metaClassName}>{meta}</div>}
      </div>
      {right !== undefined && <div className="list-right">{right}</div>}
    </button>
  );
}

export function ClientLikeRow({
  "data-component": dataComponent,
  row,
}: {
  "data-component": string;
  row: ListRow;
}) {
  const hasDue = Boolean(row.due || row.dueSub);
  const interactive = typeof row.onClick === "function";
  const badges = row.badges?.length
    ? row.badges
    : [{ label: row.badge, tone: row.badgeTone }];

  const handleKey = interactive
    ? (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          row.onClick?.();
        }
      }
    : undefined;

  return (
    <div
      className="list-item"
      data-component={dataComponent}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={row.onClick}
      onKeyDown={handleKey}
    >
      <div className={`list-avatar ${avatarToneClass[row.avatarTone ?? "primary"]}`}>{row.initial}</div>
      <div className="list-info flex flex-col">
        <div className="list-name">
          <span
            className="list-name-text"
            data-component={`${dataComponent}_name`}
            data-slot="list-name-text"
          >
            {row.name}
          </span>
        </div>
        <div className={hasDue ? "list-meta list-meta-due" : "list-meta"}>
          {hasDue ? (
            <>
              {row.due && <span className={`dday ${row.dueTone ?? ""}`}>{row.due}</span>}
              {row.dueSub && <span className="dday-sub">{row.dueSub}</span>}
            </>
          ) : (
            row.meta
          )}
        </div>
      </div>
      <div className="list-right">{row.periodMismatch === true ? (
        <PeriodMismatchIndicator data-component={`${dataComponent}_period-mismatch-warning`} />
      ) : (
        <ListRowBadges data-component={`${dataComponent}_badges`} badges={badges} />
      )}</div>
    </div>
  );
}

export function ContractList({
  "data-component": dataComponent,
  sections,
  rowStyle,
}: {
  "data-component": string;
  sections: Array<{ title: string; rows: ContractRow[] }>;
  rowStyle?: (index: number) => CSSProperties;
}) {
  return (
    <>
      {sections.map((section, sectionIndex) => (
        <div
          className="section-block"
          key={section.title}
          data-component={`${dataComponent}_section-${sectionIndex + 1}`}
          data-source-component={CONTRACT_LIST_SOURCE_COMPONENT}
        >
          <div className="section-header">{section.title}</div>
          {section.rows.map((row, idx) => {
            const interactive = typeof row.onClick === "function";
            return (
              <div
                className="contract-item"
                key={`${section.title}-${row.id ?? row.name}`}
                data-component={`${dataComponent}_section-${sectionIndex + 1}_row-${idx + 1}`}
                data-progress={row.badge}
                role={interactive ? "button" : undefined}
                tabIndex={interactive ? 0 : undefined}
                onClick={row.onClick}
                style={rowStyle?.(idx)}
                onKeyDown={
                  interactive
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          row.onClick?.();
                        }
                      }
                    : undefined
                }
              >
                <div className={`contract-icon ${iconToneClass[row.iconTone]}`}>
                  <FileCheck2 size={18} strokeWidth={2.5} />
                </div>
                <div className="contract-info">
                  <div className="contract-title">{row.name}</div>
                  <div className="contract-meta">
                    <span className={row.badgeTone === "green" ? "step-label muted" : "step-label"}>{row.meta}</span>
                  </div>
                </div>
                <div className="list-right">
                  <Badge label={row.badge} tone={row.badgeTone} />
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

export function MenuGroups({
  groups,
  dataComponent,
}: {
  groups: MenuGroup[];
  /** Canonical data-component base of the surface these groups render into. */
  dataComponent: string;
}) {
  const groupBase = `${dataComponent}_group`;
  const rowBase = `${groupBase}_row`;

  return (
    <>
      {groups.map((group) => (
        <MobileMenuGroup data-component={groupBase} title={group.title} key={group.title}>
          {group.rows.map((row) => {
            const badgeSkeletonStyle = row.badgeSkeletonWidth
              ? ({ "--menu-badge-skeleton-width": row.badgeSkeletonWidth } as CSSProperties)
              : undefined;
            const valueSkeletonStyle = row.valueSkeletonWidth
              ? ({ "--menu-value-skeleton-width": row.valueSkeletonWidth } as CSSProperties)
              : undefined;
            const rightContent = (
              <div className="menu-right">
                {row.badgeLoading ? (
                  <span
                    className="menu-badge menu-badge-skeleton skeleton-base"
                    data-component={`${rowBase}_badge-skeleton`}
                    style={badgeSkeletonStyle}
                    aria-hidden="true"
                  />
                ) : row.badge ? (
                  <span className="menu-badge">{row.badge}</span>
                ) : null}
                {row.valueLoading ? (
                  <span
                    className="menu-value menu-value-skeleton skeleton-base"
                    data-component={`${rowBase}_value-skeleton`}
                    style={valueSkeletonStyle}
                    aria-hidden="true"
                  />
                ) : row.value ? (
                  <span className="menu-value">{row.value}</span>
                ) : null}
                {row.statusLabel ? (
                  <span className="menu-status-pill">{row.statusLabel}</span>
                ) : (
                  <ChevronRight size={16} strokeWidth={2} />
                )}
              </div>
            );
            return (
              <MobileMenuRow
                data-component={rowBase}
                key={`${group.title}-${row.label}`}
                label={row.label}
                icon={row.icon}
                tone={row.tone}
                href={row.href}
                disabled={row.disabled}
                rightContent={rightContent}
              />
            );
          })}
        </MobileMenuGroup>
      ))}
    </>
  );
}
