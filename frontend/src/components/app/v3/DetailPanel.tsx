"use client";

import React from "react";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { DetailTabs } from "./DetailTabs";
import { PanelTitleGroup, type PanelTitleNotice } from "./PanelTitleGroup";
import { useSplitLayoutNavOptional } from "./SplitLayoutContext";
import { useScrollActivity } from "./useScrollActivity";

const SOURCE_COMPONENT = "DetailPanel";

type DetailPanelSourceComponent = typeof SOURCE_COMPONENT | "ClientDetailPanel";

interface DetailPanelProps {
  "data-component": string;
  /** @internal Zero-DOM wrapper ownership only. */
  sourceComponent?: DetailPanelSourceComponent;
  /** Fully custom header (escape hatch for centered layouts etc.) */
  header?: React.ReactNode;
  /** Optional avatar element on the left */
  avatar?: React.ReactNode;
  /** Title text or node, replaced by a skeleton while loading. */
  title?: React.ReactNode;
  /** Subtitle below the title, including while the body is loading. */
  subtitle?: React.ReactNode;
  /**
   * One-line notice on the subtitle's line, right after it (tone, optional icon, content). Adds
   * no height and reserves no space while absent. Reusable for any state the reader should see
   * before the panel body; hidden while loading.
   */
  headerNotice?: PanelTitleNotice | null;
  /**
   * Keep the title row and the subtitle line fixed one-line boxes, so the header is the same size
   * whether its values are loading, loaded or absent. See `PanelTitleGroup` `stableLines`.
   */
  stableHeaderLines?: boolean;
  /** Badges/chips rendered before the title (leftmost position) */
  badgesLeft?: React.ReactNode;
  /** Badges/chips inline after the title */
  badges?: React.ReactNode;
  /** Badges/chips pushed to the far right of the title row */
  badgesRight?: React.ReactNode;
  /** Trailing content on the right side of the header (e.g. Stepper) */
  trailing?: React.ReactNode;
  /** Optional stepper rendered on the right side of the structured header */
  stepper?: React.ReactNode;
  /** Controls whether the stepper shares the title row or renders below it. */
  stepperPlacement?: "inline" | "below-title";
  /** Optional action row rendered between header and tabs. */
  headerAction?: React.ReactNode;
  /** Optional back button rendered at the top of the header. Overrides SplitLayout compact back behavior. */
  backAction?: {
    label: React.ReactNode;
    onClick: () => void;
  };
  compactBackLabel?: React.ReactNode;
  tabs?: React.ReactNode;
  overlay?: React.ReactNode;
  emptyState?: React.ReactNode;
  footer?: React.ReactNode;
  footerClassName?: string;
  isLoading?: boolean;
  loadingContent?: React.ReactNode;
  mainAnimationKey?: React.Key;
  children: React.ReactNode;
}

export const DETAIL_PANEL_FOOTER_CLASS_NAME =
  "shrink-0 border-t border-v3-border bg-white px-[calc(24px*var(--glint-ui-scale,1))] py-[calc(16px*var(--glint-ui-scale,1))] flex flex-wrap items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))]";
export const DETAIL_PANEL_FOOTER_PROGRESS_CLASS_NAME =
  "min-w-0 text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted";
export const DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME =
  "ml-auto flex shrink-0 flex-wrap justify-end gap-[calc(12px*var(--glint-ui-scale,1))]";

export interface DetailPanelFooterActionsProps {
  "data-component": string;
  children: React.ReactNode;
}

export function DetailPanelFooterActions({
  "data-component": dataComponent,
  children,
}: DetailPanelFooterActionsProps) {
  return (
    <div
      data-component={dataComponent}
      data-slot="detail-panel-footer-actions"
      data-source-component="DetailPanelFooterActions"
      className={DETAIL_PANEL_FOOTER_ACTIONS_CLASS_NAME}
    >
      {children}
    </div>
  );
}

function DetailPanelTextSkeleton({ name }: { name: string }) {
  return (
    <span aria-hidden="true">
      {/* The heading's text line sets the height at the current font size and scale. */}
      {"\u200b"}
      <span
        data-component={name}
        data-slot="skeleton"
        className="pointer-events-none absolute inset-y-0 left-0 my-auto h-[calc(18px*var(--glint-ui-scale,1))] w-36 max-w-full animate-pulse rounded-md bg-v3-dim-white"
      />
    </span>
  );
}

export function DetailPanel({
  "data-component": dataComponent,
  sourceComponent = SOURCE_COMPONENT,
  header = null,
  avatar,
  title,
  subtitle,
  headerNotice = null,
  stableHeaderLines = false,
  badgesLeft,
  badges,
  badgesRight,
  trailing,
  stepper,
  stepperPlacement = "inline",
  headerAction,
  backAction,
  compactBackLabel = "목록으로 돌아가기",
  tabs,
  overlay,
  emptyState,
  footer,
  footerClassName,
  isLoading = false,
  loadingContent,
  mainAnimationKey,
  children,
}: DetailPanelProps) {
  const splitLayoutNav = useSplitLayoutNavOptional();
  const { isScrollActive, handleScroll } = useScrollActivity();
  const resolvedOverlay = overlay ?? emptyState;
  const showCompactBackButton = splitLayoutNav?.isMobile ?? false;
  const shouldAnimateMain = mainAnimationKey !== undefined && !showCompactBackButton;

  const resolvedTitle =
    isLoading && title ? (
      <DetailPanelTextSkeleton
        name={`${dataComponent}_header_title-group_title-row_title_text-skeleton`}
      />
    ) : title;
  const hasTitleBadges = !!(badgesLeft || badges || badgesRight);
  const hasStructuredHeader = !!resolvedTitle;
  const hasHeaderTrailing = !!stepper || !!trailing;
  const shouldPlaceStepperBelowTitle = stepperPlacement === "below-title" && !!stepper;
  // Without a stepper, trailing actions (badge, buttons, chips) are `shrink-0` and
  // would squeeze the title to a sliver on a phone, so below md they stack right-aligned under it.
  const shouldStackTrailingBelowMd = !!trailing && !stepper;
  const renderedTabs =
    React.isValidElement<React.ComponentProps<typeof DetailTabs>>(tabs) &&
    tabs.type === DetailTabs
      ? React.cloneElement(tabs, {
          "data-component": tabs.props["data-component"] ?? `${dataComponent}_tabs_tab-list`,
          isLoading: isLoading || tabs.props.isLoading,
        })
      : tabs;

  const renderedHeader = hasStructuredHeader ? (
    <div className={cn(
      "flex justify-between gap-[calc(16px*var(--glint-ui-scale,1))]",
      shouldPlaceStepperBelowTitle
        ? "flex-col items-stretch"
        : stepper
          ? "flex-col items-stretch md:flex-row md:items-center"
          : "items-center",
      shouldStackTrailingBelowMd && "max-md:flex-col max-md:items-stretch",
    )}>
      <div className="flex min-w-0 flex-1 items-center gap-[calc(12px*var(--glint-ui-scale,1))]">
        {avatar}
        <PanelTitleGroup
          data-component={`${dataComponent}_header_title-group`}
          title={resolvedTitle}
          subtitle={subtitle}
          notice={isLoading ? null : headerNotice}
          stableLines={stableHeaderLines}
          badgesLeft={badgesLeft}
          badges={badges}
          badgesRight={badgesRight}
          className="flex-1"
          subtitleClassName="min-w-0 max-w-full overflow-hidden text-[calc(14px*var(--glint-ui-scale,1))]"
          titleClassName={cn(
            "relative text-[calc(16px*var(--glint-ui-scale,1))]",
            !hasTitleBadges && "w-full",
            hasTitleBadges && isLoading && "w-36 max-w-full",
          )}
        />
      </div>
      {hasHeaderTrailing ? (
        <div className={cn(
          "flex shrink-0 items-center gap-[calc(8px*var(--glint-ui-scale,1))]",
          shouldPlaceStepperBelowTitle && "w-full min-w-0 max-w-full justify-center overflow-x-auto",
          shouldStackTrailingBelowMd && "max-md:flex-wrap max-md:justify-end",
        )}>
          {stepper}
          {trailing}
        </div>
      ) : null}
    </div>
  ) : header;

  // With compact-below-breakpoint CSS the first paint is already compact, so the back action is
  // rendered before the mode is measured and CSS hides it above the breakpoint.
  const showCssCompactBackButton =
    !showCompactBackButton && !!renderedHeader && (splitLayoutNav?.compactBelowBreakpointCss ?? false);
  const resolvedBackAction = backAction ?? (
    (showCompactBackButton || showCssCompactBackButton) && splitLayoutNav
      ? { label: compactBackLabel, onClick: splitLayoutNav.goToList }
      : null
  );
  const hideBackActionAboveBreakpoint = !backAction && showCssCompactBackButton;
  // Only the automatic back action under the compact-CSS opt-in fills the header width so its box
  // does not change when the label font activates; an explicit backAction or a panel without the
  // opt-in keeps its content width (and hit area).
  const isAutomaticCompactBackAction =
    !backAction && !!resolvedBackAction && (splitLayoutNav?.compactBelowBreakpointCss ?? false);

  return (
    <div
      data-component={dataComponent}
      data-slot="detail-panel"
      data-has-stepper={stepper ? "true" : undefined}
      data-source-component={sourceComponent}
      className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[28px] bg-white shadow-v3"
    >
      {(resolvedBackAction || renderedHeader) && (
        <header data-component={`${dataComponent}_header`} data-slot="detail-panel-header" className="px-[calc(24px*var(--glint-ui-scale,1))] py-[calc(20px*var(--glint-ui-scale,1))]">
          {resolvedBackAction && (
            <button
              data-component={`${dataComponent}_header_back`}
              type="button"
              className={cn(
                "mb-[calc(16px*var(--glint-ui-scale,1))] inline-flex items-center gap-[calc(6px*var(--glint-ui-scale,1))] self-start text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted transition-colors hover:text-v3-primary md:mb-[calc(24px*var(--glint-ui-scale,1))] md:text-[calc(12.8px*var(--glint-ui-scale,1))]",
                isAutomaticCompactBackAction && "w-full justify-start",
                hideBackActionAboveBreakpoint && "min-[1280px]:hidden",
              )}
              onClick={resolvedBackAction.onClick}
            >
              <ChevronLeft className="h-[calc(18px*var(--glint-ui-scale,1))] w-[calc(18px*var(--glint-ui-scale,1))] md:h-[calc(20px*var(--glint-ui-scale,1))] md:w-[calc(20px*var(--glint-ui-scale,1))]" aria-hidden="true" />
              {resolvedBackAction.label}
            </button>
          )}
          {renderedHeader}
        </header>
      )}
      {headerAction && <div data-component={`${dataComponent}_header-action`} className="px-[calc(24px*var(--glint-ui-scale,1))] pb-[calc(24px*var(--glint-ui-scale,1))]">{headerAction}</div>}
      {renderedTabs && <div data-component={`${dataComponent}_tabs`} className="px-[calc(24px*var(--glint-ui-scale,1))]">{renderedTabs}</div>}
      {resolvedOverlay ? (
        <div
          data-component={`${dataComponent}_overlay`}
          data-slot="detail-panel-overlay"
          className={cn(
            "pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-[calc(24px*var(--glint-ui-scale,1))]",
            overlay ? "-translate-y-[calc(12px*var(--glint-ui-scale,1))]" : undefined,
          )}
        >
          {resolvedOverlay}
        </div>
      ) : null}
      <div
        key={shouldAnimateMain ? mainAnimationKey : undefined}
        data-component={`${dataComponent}_main`}
        data-slot="detail-panel-main"
        className={cn(
          "glint-ui-scale-scope relative flex min-h-0 flex-1 flex-col",
          shouldAnimateMain && "animate-v3-slide-up",
        )}
      >
        <div
          data-component={`${dataComponent}_main_scroll-content`}
          data-slot="detail-panel-scroll-content"
          className="scrollbar-on-scroll flex min-h-0 flex-1 flex-col overflow-y-auto p-[calc(24px*var(--glint-ui-scale,1))]"
          data-scroll-active={isScrollActive ? "true" : "false"}
          onScroll={handleScroll}
          aria-busy={isLoading || undefined}
        >
          {isLoading ? loadingContent : children}
        </div>
        <div
          data-component={`${dataComponent}_main_bottom-spacer`}
          data-slot="detail-panel-bottom-spacer"
          className="h-[calc(24px*var(--glint-ui-scale,1))] shrink-0 bg-white"
        />
      </div>
      {footer ? (
        <footer
          data-component={`${dataComponent}_footer`}
          data-slot="detail-panel-footer"
          className={cn(DETAIL_PANEL_FOOTER_CLASS_NAME, footerClassName)}
        >
          {footer}
        </footer>
      ) : null}
    </div>
  );
}
