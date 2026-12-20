import { render, screen } from "@testing-library/react";

import { InfoRow } from "./InfoRow";

const label = "서비스 기간";
const value = "2026.11.13 ~ 2026.12.21";
const dataComponent = "mobile_clients_confirmation_period";

describe("InfoRow", () => {
  it("renders as before by default", () => {
    const { container, rerender } = render(<InfoRow label={label} value={value} />);
    const expectDefaultClasses = () => {
      expect(container.firstElementChild).toHaveAttribute(
        "class",
        "flex items-center justify-between py-2.5 border-b border-v3-border last:border-b-0",
      );
      expect(screen.getByText(label).className).toBe("text-[0.8rem] text-v3-text-muted");
      expect(screen.getByText(value).className).toBe("text-[0.8rem] font-semibold text-v3-dark");
    };

    expectDefaultClasses();
    rerender(<InfoRow label={label} value={value} wrap="auto" />);
    expectDefaultClasses();
  });

  it("keeps the label whole and lets the value wrap", () => {
    const { container } = render(
      <InfoRow data-component={dataComponent} label={label} value={value} wrap="value" />,
    );

    const wrapper = container.firstElementChild;
    expect(wrapper).toHaveClass("gap-3");
    expect(wrapper).toHaveAttribute("data-component", dataComponent);
    expect(wrapper).toHaveAttribute("data-source-component", "InfoRow");
    expect(screen.getByText(label)).toHaveClass("max-w-[55%]", "shrink-0", "break-keep", "[overflow-wrap:anywhere]");
    expect(screen.getByText(value)).toHaveClass("min-w-0", "break-keep", "text-right");
  });
});
