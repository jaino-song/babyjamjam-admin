interface SessionCutValueProps {
  "data-component": string;
  original: string;
  current: string;
  stacked?: boolean;
}

export function formatPrice(price: string | null): string {
  if (!price) return "-";
  const amount = Number(price.replace(/,/g, ""));
  if (Number.isNaN(amount)) return price;
  return `${amount.toLocaleString("ko-KR")}원`;
}

export function SessionCutValue({
  "data-component": dataComponent,
  original,
  current,
  stacked = false,
}: SessionCutValueProps) {
  return (
    <span
      data-component={dataComponent}
      data-slot="session-cut-value"
      data-source-component="SessionCutValue"
      className={stacked ? "inline-flex flex-col items-end" : "whitespace-nowrap"}
    >
      <span data-component={`${dataComponent}_original`} data-slot="original" className="text-v3-text-muted line-through">
        <span className="sr-only">변경 전 </span>{original}
      </span>
      {!stacked && <span aria-hidden="true">{" → "}</span>}
      <span data-component={`${dataComponent}_current`} data-slot="current">
        <span className="sr-only">변경 후 </span>{current}
      </span>
    </span>
  );
}
