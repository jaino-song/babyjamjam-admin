"use client";

import { cn } from "@/lib/utils";

const SOURCE_COMPONENT = "FilterChips";

export interface FilterChipItem<Value extends string> {
  label: string;
  value: Value;
  /** Shown after the label. Omit while it is unknown. */
  count?: number;
}

interface FilterChipsProps<Value extends string> {
  "data-component": string;
  /** Names the group, visibly and for screen readers. */
  label: string;
  items: readonly FilterChipItem<Value>[];
  activeValue: Value;
  onChange: (value: Value) => void;
}

/** One single-choice filter row. Wraps onto a second line when the panel is narrow. */
export function FilterChips<Value extends string>({
  "data-component": dataComponent,
  label,
  items,
  activeValue,
  onChange,
}: FilterChipsProps<Value>) {
  return (
    <div
      data-component={dataComponent}
      data-source-component={SOURCE_COMPONENT}
      role="group"
      aria-label={label}
      className="flex flex-wrap items-center gap-[calc(6px*var(--glint-ui-scale,1))]"
    >
      <span
        data-component={`${dataComponent}_label`}
        aria-hidden="true"
        className="mr-[calc(4px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
      >
        {label}
      </span>
      {items.map((item) => {
        const isActive = item.value === activeValue;
        return (
          <button
            key={item.value}
            type="button"
            data-component={`${dataComponent}_chip`}
            aria-pressed={isActive}
            onClick={() => onChange(item.value)}
            className={cn(
              "inline-flex h-[calc(28px*var(--glint-ui-scale,1))] shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))] rounded-full border px-[calc(12px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-scale,1))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v3-primary focus-visible:ring-offset-2",
              isActive
                ? "border-v3-primary bg-v3-primary-light text-v3-primary"
                : "border-v3-border bg-white text-v3-text-muted hover:bg-v3-dim-white hover:text-v3-text",
            )}
          >
            {item.label}
            {item.count !== undefined ? <span className="font-semibold tabular-nums">{item.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
