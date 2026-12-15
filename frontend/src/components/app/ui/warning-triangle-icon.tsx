import { TriangleAlert } from "lucide-react";

const ICON_STROKE_WIDTH = 2.25;

export interface WarningTriangleIconProps {
  "data-component"?: string;
  /** What the symbol means: the accessible name and the hover title. */
  label: string;
}

export function WarningTriangleIcon({
  "data-component": dataComponent,
  label,
}: WarningTriangleIconProps) {
  return (
    <span
      data-component={dataComponent || undefined}
      data-slot="warning-triangle-icon"
      data-source-component="WarningTriangleIcon"
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex shrink-0 items-center justify-center text-v3-orange"
    >
      <TriangleAlert aria-hidden="true" strokeWidth={ICON_STROKE_WIDTH} className="size-[calc(20px*var(--glint-ui-scale,1))]" />
    </span>
  );
}
