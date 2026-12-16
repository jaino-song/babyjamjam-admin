import type { MessageAutomationPolicyRow } from "@babyjamjam/shared/types/message";

const SOURCE_COMPONENT = "PolicyInfoRows";

interface PolicyInfoRowsProps {
  "data-component": string;
  title?: string;
  rows: MessageAutomationPolicyRow[];
}

export function PolicyInfoRows({
  "data-component": dataComponent,
  title = "규칙",
  rows,
}: PolicyInfoRowsProps) {
  return (
    <section
      data-component={dataComponent}
      data-slot="info-card"
      data-source-component={SOURCE_COMPONENT}
      className="info-card !rounded-[18px] !px-[16px] !py-[14px]"
    >
      <div
        data-component={`${dataComponent}_title`}
        data-slot="info-card-title"
        className="info-card-title !mb-[8px] !text-[0.6rem]"
      >
        {title}
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          data-component={`${dataComponent}_${row.id}`}
          data-slot="info-row"
          className="info-row !gap-[12px] !py-[8px] !text-[0.78rem]"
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
            className="info-row-value"
          >
            {row.value}
          </span>
        </div>
      ))}
    </section>
  );
}
