import type { ChangeEventHandler, InputHTMLAttributes, SelectHTMLAttributes } from "react";

import styles from "@/app/(shell)/contracts/new/page.module.css";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function ContractFormInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={styles.formInput} {...props} data-source-component="ContractFormInput" />;
}

export function ContractFormSelect({
  state,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  state?: "loading" | "disabled";
}) {
  return (
    <div
      data-source-component="ContractFormSelect"
      className={cn(
        styles.selectWrap,
        state === "loading" && styles.loadingSelect,
        state === "disabled" && styles.disabledSelect,
      )}
    >
      <select className={styles.formInput} {...props}>
        {children}
      </select>
    </div>
  );
}

export function ContractPriceInput({
  dataComponent,
  value,
  isAutoFillPending,
  placeholder,
  onChange,
  ariaDescribedBy,
}: {
  dataComponent: string;
  value: string;
  isAutoFillPending: boolean;
  placeholder: string | undefined;
  onChange: ChangeEventHandler<HTMLInputElement>;
  ariaDescribedBy: string | undefined;
}) {
  return (
    <div data-source-component="ContractPriceInput" className={styles.priceInput}>
      <input
        data-component={dataComponent}
        className={styles.formInput}
        value={value}
        disabled={isAutoFillPending}
        aria-busy={isAutoFillPending || undefined}
        onChange={onChange}
        inputMode="numeric"
        placeholder={placeholder}
        aria-describedby={ariaDescribedBy}
      />
      {isAutoFillPending ? (
        <Skeleton
          aria-hidden="true"
          data-component={`${dataComponent}_skeleton`}
          data-slot="price-value-skeleton"
          className={styles.priceSkeleton}
        />
      ) : null}
      <span>원</span>
    </div>
  );
}
