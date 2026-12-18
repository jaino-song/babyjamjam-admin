import * as React from "react";
import { render } from "@testing-library/react";
import { Input } from "./input";

describe("Input Component", () => {
  it("renders default variant correctly", () => {
    const { container } = render(<Input />);
    const input = container.querySelector("input");
    expect(input).toHaveClass("rounded-[calc(var(--choice-input-radius)*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("border-input");
  });

  it("renders v3 variant correctly", () => {
    const { container } = render(<Input variant="v3" />);
    const input = container.querySelector("input");
    expect(input).toHaveClass("h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("min-h-[calc(var(--choice-field-min-height)*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("border-[length:var(--choice-field-border-width)]");
    expect(input).toHaveClass("border-input");
    expect(input).toHaveClass("px-[calc(14px*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("py-[calc(8px*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("text-[length:calc(var(--choice-field-text-size)*var(--glint-ui-text-scale,1))]");
    expect(input).toHaveClass("focus-visible:border-v3-primary");
    expect(input).toHaveClass("focus-visible:ring-[3px]");
  });

  it("renders v3-pill variant correctly", () => {
    const { container } = render(<Input variant="v3-pill" />);
    const input = container.querySelector("input");
    expect(input).toHaveClass("rounded-[calc(var(--choice-field-pill-radius)*var(--glint-ui-scale,1))]");
    expect(input).toHaveClass("border-input");
  });
});
