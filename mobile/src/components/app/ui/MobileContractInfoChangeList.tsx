import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { CONTRACT_INFO_CHANGE_LIST_TITLE } from "@babyjamjam/shared/utils/contract-info-changes";

export interface MobileContractInfoChangeListRow {
  key: string;
  label: string;
  previous: string;
  next: string;
}

export interface MobileContractInfoChangeListProps {
  "data-component": string;
  rows: MobileContractInfoChangeListRow[];
  title?: string;
}

export function MobileContractInfoChangeList({
  "data-component": dataComponent,
  rows,
  title = CONTRACT_INFO_CHANGE_LIST_TITLE,
}: MobileContractInfoChangeListProps) {
  return (
    <div
      data-component={dataComponent}
      data-source-component="MobileContractInfoChangeList"
      className="grid min-w-0 grid-cols-1 gap-2.5 rounded-[18px] bg-white p-4"
    >
      <p
        data-component={`${dataComponent}_title`}
        className="[overflow-wrap:anywhere] text-sm font-semibold text-v3-dark"
      >
        {title}
      </p>
      <dl className="m-0 grid grid-cols-1 gap-2.5">
        {rows.map((row, index) => (
          <div
            key={row.key}
            data-component={`${dataComponent}_row-${index + 1}`}
            data-field={row.key}
            className="flex items-center justify-between gap-3 text-[12.8px]"
          >
            <dt className="shrink-0 font-semibold text-v3-text-muted">{row.label}</dt>
            <dd className="m-0 flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-right text-v3-text-muted">
              <del data-slot="contract-info-change-previous" className="[overflow-wrap:anywhere]">
                {row.previous}
              </del>
              <ArrowRight
                data-slot="contract-info-change-arrow"
                aria-hidden="true"
                strokeWidth={2.25}
                className="size-3.5 shrink-0"
              />
              <strong data-slot="contract-info-change-next" className="[overflow-wrap:anywhere] font-bold text-v3-dark">
                {row.next}
              </strong>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export interface MobileContractInfoChangeListGroupProps {
  "data-component": string;
  children: ReactNode;
}

export function MobileContractInfoChangeListGroup({
  "data-component": dataComponent,
  children,
}: MobileContractInfoChangeListGroupProps) {
  return (
    <div
      data-component={dataComponent}
      data-source-component="MobileContractInfoChangeListGroup"
      className="grid min-w-0 grid-cols-1 gap-[12px]"
    >
      {children}
    </div>
  );
}
