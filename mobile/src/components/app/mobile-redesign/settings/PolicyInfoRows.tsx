import type { MessageAutomationPolicyRow } from "@babyjamjam/shared/types/message";

const SOURCE_COMPONENT = "PolicyInfoRows";

interface PolicyInfoRowsProps {
  "data-component": string;
  title?: string;
  rows: MessageAutomationPolicyRow[];
  /** Keep every value on one fixed-height line that scrolls inside its own labelled, focusable box. */
  boundedValues?: boolean;
}

const BOUNDED_VALUE_CLASS =
  "min-w-0 w-[60%] shrink-0 h-[calc(18px*var(--glint-ui-scale,1))] overflow-x-auto overflow-y-hidden whitespace-nowrap leading-[calc(18px*var(--glint-ui-scale,1))] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

export function PolicyInfoRows({
  "data-component": dataComponent,
  title = "규칙",
  rows,
  boundedValues = false,
}: PolicyInfoRowsProps) {
  return (
    <section
      data-component={dataComponent}
      data-slot="info-card"
      data-source-component={SOURCE_COMPONENT}
      className="info-card !rounded-[calc(18px*var(--glint-ui-scale,1))] !px-[calc(16px*var(--glint-ui-scale,1))] !py-[calc(14px*var(--glint-ui-scale,1))]"
    >
      <div
        data-component={`${dataComponent}_title`}
        data-slot="info-card-title"
        className="info-card-title !mb-[calc(8px*var(--glint-ui-scale,1))] !text-[calc(0.6rem*var(--glint-ui-scale,1))]"
      >
        {title}
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          data-component={`${dataComponent}_${row.id}`}
          data-slot="info-row"
          className="info-row !gap-[calc(12px*var(--glint-ui-scale,1))] !py-[calc(8px*var(--glint-ui-scale,1))] !text-[calc(0.78rem*var(--glint-ui-scale,1))]"
        >
          <span
            data-component={`${dataComponent}_${row.id}_label`}
            data-slot="info-row-label"
            className="info-row-label"
          >
            {row.label}
          </span>
          <span
            data-component={`${dataComponent}_${row.id}_value`}
            data-slot="info-row-value"
            role={boundedValues ? "group" : undefined}
            aria-label={boundedValues ? `${row.label} 내용` : undefined}
            tabIndex={boundedValues ? 0 : undefined}
            className={boundedValues ? `info-row-value ${BOUNDED_VALUE_CLASS}` : "info-row-value"}
          >
            {row.value}
          </span>
        </div>
      ))}
    </section>
  );
}
