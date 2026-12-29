"use client";

import type { SelectHTMLAttributes } from "react";

import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { FormNativeSelect } from "@/components/app/ui/form-section";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n/translations";
import { useLocale } from "@/providers/LocaleProvider";

export interface ClientVoucherYearSelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value" | "children"> {
  id: string;
  /** Full data-component path of this root (a child of the caller's owner); every part appends to its immediate owner. */
  "data-component": string;
  /** Voucher years from the server. `undefined` until the first response arrives. */
  years: readonly number[] | undefined;
  /** The final failure of the years lookup (no data to show). */
  isError?: boolean;
  isRetrying?: boolean;
  onRetry?: () => void;
  /** The year the form currently works with (it may be derived from dates and not confirmed yet). */
  resolvedYear: number;
  /** A year the user or the saved record already fixed; `null` while the year is only derived. */
  confirmedYear: number | null;
  placeholder?: string;
  onValueChange: (value: string) => void;
}

/**
 * Voucher-year select that keeps one frame (label slot owner, control, border) from the first
 * render. Before the years list arrives it holds a confirmed year as the only option, masks a
 * year that is merely derived, and stays locked so an empty chooser can never open.
 */
export function ClientVoucherYearSelect({
  years,
  isError = false,
  isRetrying = false,
  onRetry,
  resolvedYear,
  confirmedYear,
  disabled,
  placeholder,
  onValueChange,
  "data-component": dataComponent,
  ...selectProps
}: ClientVoucherYearSelectProps) {
  const locale = useLocale();
  const valueFrameComponent = `${dataComponent}_value-frame`;
  const selectWrapComponent = `${valueFrameComponent}_select-wrap`;
  const isLoaded = years !== undefined;
  const isPending = !isLoaded && !isError;
  const isMasked = isPending && confirmedYear === null;

  const hasNoEligibleYears = isLoaded && years.length === 0;
  const toOption = (year: number) => ({ value: String(year), label: `${year}년` });
  // The confirmed year is what the form holds; keep it visible even when the list omits it.
  // Eligible years keep the server order; an omitted saved year is appended at the end.
  const options = [...(years ?? []), ...(confirmedYear !== null && !years?.includes(confirmedYear) ? [confirmedYear] : [])].map(toOption);
  const value = confirmedYear !== null ? String(confirmedYear) : isLoaded && !hasNoEligibleYears ? String(resolvedYear) : "";
  const emptyLabel = hasNoEligibleYears && confirmedYear === null ? t(locale, "clients.form.voucher-year-empty") : undefined;

  return (
    <div data-component={dataComponent} data-slot="voucher-year-frame" data-source-component="ClientVoucherYearSelect">
      <div data-component={valueFrameComponent} data-slot="voucher-year-value-frame" className="relative">
        <FormNativeSelect
          {...selectProps}
          disabled={disabled || !isLoaded || hasNoEligibleYears}
          aria-busy={isPending || undefined}
          placeholder={isMasked ? undefined : (emptyLabel ?? placeholder)}
          value={value}
          options={options}
          onValueChange={onValueChange}
          wrapDataComponent={selectWrapComponent}
          selectDataComponent={`${selectWrapComponent}_select`}
          iconDataComponent={`${selectWrapComponent}_select-icon`}
        />
        {isMasked ? (
          <Skeleton
            aria-hidden="true"
            data-component={`${valueFrameComponent}_value-skeleton`}
            className="pointer-events-none absolute left-[calc(14px*var(--glint-ui-scale,1))] top-1/2 h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(56px*var(--glint-ui-scale,1))] -translate-y-1/2"
          />
        ) : null}
      </div>
      {isError && onRetry ? (
        <QueryErrorState
          dataComponent={`${dataComponent}_error`}
          size="inline"
          title="바우처 연도를 불러오지 못했습니다"
          onRetry={onRetry}
          isRetrying={isRetrying}
        />
      ) : null}
    </div>
  );
}
