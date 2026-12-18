import * as React from "react";
import { render } from "@testing-library/react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

describe("Select Component", () => {
  it("renders the shared compact input trigger styles by default", () => {
    const { container } = render(
      <Select>
        <SelectTrigger>
          <SelectValue placeholder="문서 선택" />
        </SelectTrigger>
      </Select>
    );

    const trigger = container.querySelector('[data-slot="select-trigger"]');

    expect(trigger).toHaveClass("h-[calc(var(--choice-field-height)*var(--glint-ui-scale,1))]");
    expect(trigger).toHaveClass("rounded-[calc(var(--choice-field-radius)*var(--glint-ui-scale,1))]");
    expect(trigger).toHaveClass("border-[length:var(--choice-field-border-width)]");
    expect(trigger).toHaveClass("border-input");
    expect(trigger).toHaveClass("text-[length:calc(var(--choice-field-text-size)*var(--glint-ui-text-scale,1))]");
    expect(trigger).toHaveClass("focus-visible:ring-[3px]");
  });

  it("renders the shared dropdown surface styles", () => {
    render(
      <Select open>
        <SelectTrigger>
          <SelectValue placeholder="문서 선택" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="contract">근로계약서</SelectItem>
        </SelectContent>
      </Select>
    );

    const content = document.body.querySelector('[data-slot="select-content"]');
    const item = document.body.querySelector('[data-slot="select-item"]');

    expect(content).toHaveClass("rounded-[calc(var(--choice-select-content-radius)*var(--glint-ui-scale,1))]");
    expect(content).toHaveClass("border-v3-border");
    expect(item).toHaveClass("rounded-[calc(var(--choice-select-item-radius)*var(--glint-ui-scale,1))]");
    expect(item).toHaveClass("text-v3-dark");
  });
});
