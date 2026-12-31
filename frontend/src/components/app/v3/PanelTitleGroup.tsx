"use client";

import React from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const SOURCE_COMPONENT = "PanelTitleGroup";

export type PanelTitleNoticeTone = "neutral" | "info" | "success" | "warning" | "danger";

/**
 * A one-line notice for state the reader should know before reading the rest of the panel
 * (e.g. "계약서와 정보가 달라요"). It sits on the subtitle's own line, right after the subtitle,
 * so it adds no height and reserves no space while absent. A long notice is cut with an
 * ellipsis; its full text stays in the DOM and in `title`, and while it is cut it can be opened in
 * place by keyboard or tap. Without a subtitle it takes its own line.
 */
export interface PanelTitleNotice {
  tone?: PanelTitleNoticeTone;
  /** Optional leading icon; sized to 14px by the slot. */
  icon?: React.ReactNode;
  content: React.ReactNode;
}

// The title row and the subtitle line are fixed boxes (26px and 21px, scaled) in a stable header: the
// 26px covers the tallest badge pill, 21px is the 14px subtitle at the page's 1.5 line height. The row
// never wraps; what does not fit scrolls sideways instead of adding a line. The title keeps its full
// width inside that scrolling row (it is never shrunk or cut), so a long name is always readable by
// scrolling; a row that really scrolls is also a keyboard stop.
const STABLE_TITLE_ROW_CLASS_NAME =
  "h-[calc(26px*var(--glint-ui-scale,1))] flex-nowrap overflow-x-auto overflow-y-hidden scrollbar-on-scroll focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-v3-primary";
const STABLE_TITLE_CLASS_NAME = "min-w-[calc(72px*var(--glint-ui-scale,1))] shrink-0 whitespace-nowrap";
const STABLE_SUBTITLE_LINE_CLASS_NAME =
  "h-[calc(21px*var(--glint-ui-scale,1))] leading-[calc(21px*var(--glint-ui-scale,1))]";

const NOTICE_TONE_CLASS_NAME: Record<PanelTitleNoticeTone, string> = {
  neutral: "text-status-neutral-fg",
  info: "text-status-info-fg",
  success: "text-status-success-fg",
  warning: "text-status-warning-fg",
  danger: "text-status-danger-fg",
};

interface PanelTitleGroupProps {
  "data-component"?: string;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Supply a boolean to keep the subtitle line mounted while its value loads. */
  isSubtitleLoading?: boolean;
  /** Badges rendered before the title (leftmost position) */
  badgesLeft?: React.ReactNode;
  /** Badges rendered after the title (default position) */
  badges?: React.ReactNode;
  /** Badges pushed to the far right of the title row */
  badgesRight?: React.ReactNode;
  /** One-line notice rendered right after the subtitle, on the same line */
  notice?: PanelTitleNotice | null;
  /**
   * Opt in when the same header is shown before and after its values arrive. The title row and the
   * subtitle row are then fixed one-line boxes that never wrap, so a badge, a skeleton, a notice or
   * a missing subtitle cannot change the group's height or move a line.
   */
  stableLines?: boolean;
  className?: string;
  titleClassName?: string;
  subtitleClassName?: string;
}

export function PanelTitleGroup({
  "data-component": dataComponent,
  title,
  subtitle,
  isSubtitleLoading,
  badgesLeft,
  badges,
  badgesRight,
  notice,
  stableLines = false,
  className,
  titleClassName,
  subtitleClassName,
}: PanelTitleGroupProps) {
  const noticeTone = notice?.tone ?? "warning";
  const Subtitle = isSubtitleLoading === undefined ? "p" : "div";
  const hasSubtitle = stableLines || Boolean(subtitle) || isSubtitleLoading !== undefined;
  // The row exists whenever a line is shared (a notice) or fixed (stable lines); its children carry its path.
  const hasSubtitleRow = hasSubtitle && (Boolean(notice) || stableLines);
  const titleId = React.useId();
  const titleRowRef = React.useRef<HTMLDivElement>(null);
  const [titleRowScrolls, setTitleRowScrolls] = React.useState(false);

  // A scrolling row is a keyboard stop (arrow keys scroll it); a row that fits stays out of the tab order.
  React.useLayoutEffect(() => {
    const row = titleRowRef.current;
    if (!stableLines || !row) return setTitleRowScrolls(false);
    const measure = () => setTitleRowScrolls(row.scrollWidth > row.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const child of Array.from(row.children)) observer.observe(child);
    return () => observer.disconnect();
  });
  const subtitleBase = dataComponent ? `${dataComponent}${hasSubtitleRow ? "_subtitle-row" : ""}` : undefined;

  const subtitleElement = hasSubtitle ? (
    <Subtitle
      data-component={subtitleBase ? `${subtitleBase}_subtitle` : undefined}
      data-slot="panel-subtitle"
      className={cn(
        "text-[calc(12.8px*var(--glint-ui-scale,1))] text-v3-text-muted",
        isSubtitleLoading !== undefined && "relative",
        // Beside a notice the subtitle keeps its line and its width; the notice gives way instead.
        notice ? "shrink-0 whitespace-nowrap" : stableLines && "truncate",
        subtitleClassName,
        // After the caller's font size, which would otherwise drop the line height.
        stableLines && STABLE_SUBTITLE_LINE_CLASS_NAME,
      )}
      aria-busy={isSubtitleLoading || undefined}
    >
      {isSubtitleLoading ? (
        <>
          {/* A zero-width space reserves a line using the subtitle's own text metrics. */}
          <span aria-hidden="true">{"\u200b"}</span>
          <Skeleton
            data-component={subtitleBase ? `${subtitleBase}_subtitle_placeholder` : undefined}
            aria-hidden="true"
            className="absolute inset-y-0 my-auto h-[0.6em] w-[3em] max-w-full"
          />
        </>
      ) : subtitle}
    </Subtitle>
  ) : null;

  const noticeElement = notice ? (
    <PanelNotice
      notice={notice}
      tone={noticeTone}
      dataComponent={subtitleBase ? `${subtitleBase}_notice` : undefined}
      ownLine={!hasSubtitle}
    />
  ) : null;

  return (
    <div
      data-component={dataComponent || undefined}
      data-slot="panel-title-group"
      data-source-component={SOURCE_COMPONENT}
      className={cn("flex min-w-0 flex-col gap-[calc(2px*var(--glint-ui-scale,1))]", className)}
    >
      <div
        ref={titleRowRef}
        data-component={dataComponent ? `${dataComponent}_title-row` : undefined}
        {...(stableLines && titleRowScrolls ? { role: "group", tabIndex: 0, "aria-labelledby": titleId } : {})}
        className={cn(
          "flex items-center gap-[calc(6px*var(--glint-ui-scale,1))]",
          stableLines ? STABLE_TITLE_ROW_CLASS_NAME : "flex-wrap",
        )}
      >
        {badgesLeft}
        <h2
          id={stableLines ? titleId : undefined}
          data-component={dataComponent ? `${dataComponent}_title-row_title` : undefined}
          title={stableLines && typeof title === "string" ? title : undefined}
          className={cn("font-bold text-v3-dark", stableLines ? STABLE_TITLE_CLASS_NAME : "truncate", titleClassName)}
        >
          {title}
        </h2>
        {badges}
        {badgesRight ? (
          <div
            data-component={dataComponent ? `${dataComponent}_title-row_badges-right` : undefined}
            className="ml-auto flex shrink-0 items-center gap-[calc(6px*var(--glint-ui-scale,1))]"
          >
            {badgesRight}
          </div>
        ) : null}
      </div>
      {hasSubtitle ? (
        hasSubtitleRow ? (
          <div
            data-component={dataComponent ? `${dataComponent}_subtitle-row` : undefined}
            data-slot="panel-subtitle-row"
            className={cn(
              "flex min-w-0 items-center gap-[calc(12px*var(--glint-ui-scale,1))]",
              stableLines && "h-[calc(21px*var(--glint-ui-scale,1))]",
            )}
          >
            {subtitleElement}
            {noticeElement}
          </div>
        ) : subtitleElement
      ) : noticeElement}
    </div>
  );
}

function PanelNotice({
  notice,
  tone,
  dataComponent,
  ownLine,
}: {
  notice: PanelTitleNotice;
  tone: PanelTitleNoticeTone;
  dataComponent?: string;
  ownLine: boolean;
}) {
  const textRef = React.useRef<HTMLSpanElement>(null);
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const [isCut, setIsCut] = React.useState(false);
  const [isOpen, setIsOpen] = React.useState(false);
  const text = typeof notice.content === "string" ? notice.content : undefined;

  // The text is cut with an ellipsis when the line is narrower than it; only then does it need a way open.
  React.useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    const measure = () => setIsCut(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [notice.content]);

  const open = isCut && isOpen;
  const toggle = () => setIsOpen((current) => !current);

  return (
    <Popover open={open} onOpenChange={setIsOpen}>
      <PopoverAnchor asChild>
        <p
          data-component={dataComponent}
          data-slot="panel-notice"
          data-tone={tone}
          role="status"
          className={cn(
            "flex min-w-0 items-center text-[calc(12.8px*var(--glint-ui-scale,1))] leading-[1.4]",
            ownLine && "mt-[calc(6px*var(--glint-ui-scale,1))]",
            NOTICE_TONE_CLASS_NAME[tone],
          )}
        >
          {/* The icon and the text are one control once the text is cut, so tapping the icon opens it too. */}
          <span
            ref={triggerRef}
            title={isCut ? text : undefined}
            className={cn(
              "flex min-w-0 items-center gap-[calc(5px*var(--glint-ui-scale,1))] [&>svg]:size-[calc(14px*var(--glint-ui-scale,1))] [&>svg]:shrink-0",
              // The hit area reaches 44px wide even when the text is cut to nothing; it adds no layout size.
              isCut && "relative cursor-pointer rounded-sm after:absolute after:inset-y-0 after:left-1/2 after:w-[max(100%,calc(44px*var(--glint-ui-scale,1)))] after:-translate-x-1/2 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current",
            )}
            {...(isCut ? {
              role: "button",
              tabIndex: 0,
              "aria-haspopup": "dialog" as const,
              "aria-expanded": open,
              onClick: toggle,
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                toggle();
              },
            } : {})}
          >
            {notice.icon}
            <span ref={textRef} title={text} className="min-w-0 truncate">
              {notice.content}
            </span>
          </span>
        </p>
      </PopoverAnchor>
      <PopoverContent
        data-component={dataComponent ? `${dataComponent}_disclosure` : undefined}
        data-tone={tone}
        side="bottom"
        align="start"
        sideOffset={4}
        avoidCollisions
        collisionPadding={8}
        className={cn(
          "w-auto max-w-[min(22rem,calc(100vw-16px))] p-[calc(12px*var(--glint-ui-scale,1))] text-[calc(12.8px*var(--glint-ui-scale,1))] leading-[1.5]",
          NOTICE_TONE_CLASS_NAME[tone],
        )}
        onInteractOutside={(event) => {
          // A press on the notice itself is the toggle's own, not a dismissal.
          if (event.target instanceof Node && triggerRef.current?.contains(event.target)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      >
        {notice.content}
      </PopoverContent>
    </Popover>
  );
}
