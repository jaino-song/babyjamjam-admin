import * as React from "react";
import { render } from "@testing-library/react";
import { Input } from "./input";

describe("Input Component", () => {
  it("renders default variant correctly", () => {
    const { container } = render(<Input />);
    const input = container.querySelector("input");
    expect(input).toHaveClass("h-(--choice-field-height)", "rounded-(--choice-field-radius)", "text-base");
    expect(input).toHaveClass("border-input");
    expect(input).toHaveClass("border-input");
  });

  it("renders v3 variant correctly", () => {
    const { container } = render(<Input variant="v3" />);
    const input = container.querySelector("input");
    expect(input).toHaveAttribute("data-source-component", "Input");
    expect(input).toHaveClass(
      "h-(--choice-field-height)",
      "rounded-(--choice-field-radius)",
      "border-(length:--choice-field-border-width)",
      "border-input",
      "px-[14px]",
      "py-0",
      "text-base",
      "leading-normal",
    );
  });

  it("renders v3-pill variant correctly", () => {
    const { container } = render(<Input variant="v3-pill" />);
    const input = container.querySelector("input");
    expect(input).toHaveClass("rounded-(--choice-field-pill-radius)");
    expect(input).toHaveClass("border-input");
  });
});
