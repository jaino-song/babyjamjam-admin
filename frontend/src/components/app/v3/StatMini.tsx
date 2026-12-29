"use client";

import React from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type StatMiniDensity = "default" | "responsive-square";

export interface StatMiniProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "className" | "onClick"> {
  icon: React.ComponentType<{ className?: string }>;
  value: string | number;
  label: string;
  colorIndex?: number;
  isLoading?: boolean;
  counter?: string;
  /** Optional alert marker pinned to the card's top-right corner, e.g. "실패 2". Omit for none. */
  marker?: string;
  density?: StatMiniDensity;
  className?: string;
  "data-component"?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  interactive?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-expanded"?: React.AriaAttributes["aria-expanded"];
  "aria-controls"?: string;
}

const colorVariants = [
  { bg: "bg-v3-primary-light", text: "text-v3-primary" },
  { bg: "bg-v3-orange-light", text: "text-v3-orange" },
  { bg: "bg-v3-green-light", text: "text-v3-green" },
  { bg: "bg-v3-burgundy-light", text: "text-v3-burgundy" },
] as const;

// The value slot next to a suffix is exactly the skeleton width, so a figure must fit that width to stay clear of the icon.
// Em widths are conservative upper bounds for Pretendard Bold: the widest digits (0 is about 0.660em, 9 about 0.643em) are
// bounded by 0.67em and the comma (about 0.29em) by 0.31em, so a run of wide digits such as 4000 or 9999999999 still fits
// the slot after shrinking.
const VALUE_SLOT_WIDTH_PX = 48;
const VALUE_FONT_SIZE_PX = 24;
const DIGIT_WIDTH_EM = 0.67;
const SEPARATOR_WIDTH_EM = 0.31;

function estimateValueWidthEm(text: string): number {
  let em = 0;
  for (const char of text) {
    if (/[0-9]/.test(char)) em += DIGIT_WIDTH_EM;
    else if (char === "," || char === "." || char === " ") em += SEPARATOR_WIDTH_EM;
    else if (/[ -~]/.test(char)) em += 0.7;
    else em += 1;
  }
  return em;
}

/** Fraction of the 24px value size at which the whole figure fits the fixed value slot; 1 when it already fits. */
function getValueFitScale(text: string): number {
  const widthPx = estimateValueWidthEm(text) * VALUE_FONT_SIZE_PX;
  if (widthPx <= VALUE_SLOT_WIDTH_PX) return 1;
  return Math.floor((VALUE_SLOT_WIDTH_PX / widthPx) * 1000) / 1000;
}

export const StatMini = React.forwardRef<HTMLButtonElement | HTMLDivElement, StatMiniProps>(
  function StatMini(
    {
      icon: Icon,
      value,
      label,
      colorIndex = 0,
      isLoading = false,
      counter = "",
      marker,
      density = "default",
      className,
      "data-component": dataComponent,
      onClick,
      interactive = false,
      disabled = false,
      "aria-label": ariaLabel,
      "aria-expanded": ariaExpanded,
      "aria-controls": ariaControls,
      ...rest
    },
    ref,
  ) {
    const sub = (part: string) => dataComponent ? `${dataComponent}_${part}` : undefined;
    const variant = colorVariants[colorIndex % colorVariants.length];
    const isResponsiveSquare = density === "responsive-square";
    const rootClassName = cn(
      isResponsiveSquare
        ? "flex h-auto min-h-[calc(96px*var(--glint-ui-scale,1))] aspect-square w-[calc(96px*var(--glint-ui-scale,1))] items-center justify-center whitespace-normal rounded-[20px] border-0 bg-white p-[calc(12px*var(--glint-ui-scale,1))] text-center shadow-v3 min-[961px]:min-h-[calc(85px*var(--glint-ui-scale,1))] min-[961px]:aspect-auto min-[961px]:w-[calc(176px*var(--glint-ui-scale,1))] min-[961px]:justify-start min-[961px]:gap-[calc(16px*var(--glint-ui-scale,1))] min-[961px]:p-[calc(16px*var(--glint-ui-scale,1))] min-[961px]:text-left"
        : "flex h-auto min-h-[calc(85px*var(--glint-ui-scale,1))] w-[calc(176px*var(--glint-ui-scale,1))] items-center justify-start gap-[calc(16px*var(--glint-ui-scale,1))] whitespace-normal rounded-[20px] border-0 bg-white p-[calc(16px*var(--glint-ui-scale,1))] shadow-v3",
      marker && "relative",
      className,
    );

    const fitStyle =
      counter && !isLoading
        ? ({ "--stat-mini-value-fit": getValueFitScale(String(value)) } as React.CSSProperties)
        : undefined;

    const content = (
      <>
        <div
          data-component={sub("icon")}
          data-slot="stat-mini-icon"
          className={cn(
            "h-[calc(48px*var(--glint-ui-scale,1))] w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[14px]",
            isResponsiveSquare ? "hidden min-[961px]:flex" : "flex",
            variant.bg,
          )}
        >
          <Icon
            className={`!h-[calc(24px*var(--glint-ui-scale,1))] !w-[calc(24px*var(--glint-ui-scale,1))] ${variant.text}`}
          />
        </div>
        <div data-component={sub("content")} data-slot="stat-mini-content" className="min-w-0 flex-1">
          <div
            data-component={sub("content_value-row")}
            data-slot="stat-mini-value-row"
            className={cn(
              "flex min-h-[calc(36px*var(--glint-ui-scale,1))] items-center gap-[calc(4px*var(--glint-ui-scale,1))]",
              isResponsiveSquare && "justify-center min-[961px]:justify-start",
            )}
          >
            <div
              data-slot="stat-mini-value-slot"
              className={cn(
                "relative min-w-0",
                // With a suffix the slot is exactly the skeleton width in every state, and the figure is anchored to the suffix
                // side, so the suffix never moves while the value loads or changes. A figure wider than the slot is never cut
                // or wrapped: its font size shrinks by display length until the whole figure fits the slot, clear of the icon.
                counter
                  ? "flex w-[calc(48px*var(--glint-ui-scale,1))] shrink-0 justify-end"
                  : isLoading && "w-[calc(48px*var(--glint-ui-scale,1))]",
              )}
            >
              {/* A non-breaking space keeps the same fractional line box during loading. */}
              <p
                data-component={isLoading ? undefined : sub("content_value-row_value")}
                data-slot={isLoading ? undefined : "stat-mini-value"}
                aria-hidden={isLoading || undefined}
                style={fitStyle}
                className={cn(
                  "min-w-0 break-words",
                  counter
                    ? "text-[length:calc(24px*var(--stat-mini-value-fit,1)*var(--glint-ui-scale,1))]"
                    : "text-[calc(24px*var(--glint-ui-scale,1))]",
                  "leading-[calc(36px*var(--glint-ui-scale,1))] font-bold text-v3-dark",
                  counter && "shrink-0 whitespace-nowrap",
                  isLoading && "invisible",
                )}
              >
                {isLoading ? "\u00A0" : value}
              </p>
              {isLoading && (
                <Skeleton
                  data-component={sub("content_value-row_value")}
                  data-slot="stat-mini-value"
                  aria-hidden="true"
                  className="absolute inset-0 my-auto h-[calc(18px*var(--glint-ui-scale,1))] bg-v3-dim-white"
                />
              )}
            </div>
            {counter ? (
              <div
                data-component={sub("content_value-row_counter")}
                data-slot="stat-mini-counter"
                className="mb-[calc(4px*var(--glint-ui-scale,1))] self-end text-[calc(11.2px*var(--glint-ui-scale,1))] text-v3-text-muted"
              >
                {counter}
              </div>
            ) : null}
          </div>
          <p
            data-component={sub("content_label")}
            data-slot="stat-mini-label"
            className="break-words text-[calc(11.2px*var(--glint-ui-scale,1))] leading-[calc(16.8px*var(--glint-ui-scale,1))] text-v3-text-muted"
          >
            {label}
          </p>
          {marker && !isLoading ? (
            <span
              data-component={sub("content_marker")}
              data-slot="stat-mini-marker"
              className="absolute right-[calc(8px*var(--glint-ui-scale,1))] top-[calc(8px*var(--glint-ui-scale,1))] rounded-full bg-v3-burgundy-light px-[calc(6px*var(--glint-ui-scale,1))] py-[calc(1px*var(--glint-ui-scale,1))] text-[calc(10.4px*var(--glint-ui-scale,1))] font-bold leading-tight text-v3-burgundy"
            >
              {marker}
            </span>
          ) : null}
        </div>
      </>
    );

    if (interactive || onClick) {
      return (
        <Button
          ref={ref as React.Ref<HTMLButtonElement>}
          type="button"
          variant="ghost"
          data-component={dataComponent}
          data-slot="stat-mini"
          data-source-component="StatMini"
          aria-busy={isLoading || undefined}
          className={cn("transition-[background-color,color,box-shadow,opacity,transform]", rootClassName)}
          onClick={onClick}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          aria-expanded={ariaExpanded}
          aria-controls={ariaControls}
          {...(rest as React.ButtonHTMLAttributes<HTMLButtonElement>)}
        >
          {content}
        </Button>
      );
    }

    return (
      <div
        ref={ref as React.Ref<HTMLDivElement>}
        data-component={dataComponent}
        data-slot="stat-mini"
        data-source-component="StatMini"
        aria-busy={isLoading || undefined}
        className={rootClassName}
        {...rest}
      >
        {content}
      </div>
    );
  },
);

StatMini.displayName = "StatMini";
