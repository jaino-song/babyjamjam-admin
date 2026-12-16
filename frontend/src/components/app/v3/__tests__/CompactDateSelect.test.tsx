import "@testing-library/jest-dom";
import { render } from "@testing-library/react";

import { CompactDateSelect } from "../CompactDateSelect";

describe("CompactDateSelect", () => {
  it("uses the same compact width for the trigger and dropdown content", () => {
    const { container } = render(
      <CompactDateSelect
        value="2026"
        onValueChange={jest.fn()}
        defaultOpen
        options={[
          { label: "2025년", value: "2025" },
          { label: "2026년", value: "2026" },
        ]}
      />,
    );

    expect(container.querySelector('[data-slot="select-trigger"]')).toHaveClass(
      "w-[calc(4.75rem*var(--glint-ui-scale,1))]",
      "justify-between",
    );
    expect(document.body.querySelector('[data-slot="select-content"]')).toHaveClass(
      "!min-w-[calc(4.75rem*var(--glint-ui-scale,1))]",
      "w-[calc(4.75rem*var(--glint-ui-scale,1))]",
    );
    expect(document.body.querySelector('[data-slot="select-item"][data-state="checked"]')).toHaveClass(
      "data-[state=checked]:!bg-[hsl(var(--v3-primary))]",
      "data-[state=checked]:!text-white",
      "[&_span[data-slot=select-item-indicator]]:hidden",
    );
  });
});
