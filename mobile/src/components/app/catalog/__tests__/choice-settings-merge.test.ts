import { createElement, type ComponentProps } from "react";
import { render } from "@testing-library/react";

import { FormNativeSelect } from "@/components/app/ui/form-section";
import { TWO_BUTTON_MODAL_SURFACE } from "@/components/app/ui/two-button-modal-look";
import { InputField } from "@/components/app/v3/InputField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

function choiceClass(classes: string, setting: string) {
  return classes.split(/\s+/).find((className) => className.includes(`${setting})`));
}

function expectOverride(classes: string, setting: string, override: string) {
  const existing = choiceClass(classes, setting);
  expect(existing).toBeDefined();
  expect(cn(existing, override)).toBe(override);
}

const badgeVariants = [
  undefined, null, "default", "secondary", "destructive", "outline", "ghost", "link",
  "success", "warning", "info", "v3", "v3-active", "v3-pending", "v3-expired", "v3-info",
] as const satisfies readonly ComponentProps<typeof Badge>["variant"][];

describe("mobile catalog choice settings and Tailwind merging", () => {
  it.each([
    ["height", "default", "--choice-button-height", "h-8"],
    ["font weight", "default", "--choice-button-font-weight", "font-bold"],
    ["background", "default", "--choice-button-primary-bg", "bg-white"],
    ["hover background", "default", "--choice-button-primary-hover-bg", "hover:bg-white"],
    ["text color", "default", "--choice-button-primary-fg", "text-v3-dark"],
    ["hover text color", "outline", "--choice-button-outline-hover-fg", "hover:text-v3-dark"],
    ["border width", "outline", "--choice-button-outline-border-width", "border-2"],
    ["border color", "outline", "--choice-button-outline-border-color", "border-v3-border"],
    ["shadow", "default", "--choice-button-primary-shadow", "shadow-none"],
  ] as const)("lets a caller override the button's %s", (_family, variant, setting, override) => {
    const { getByRole } = render(createElement(Button, { variant }, "Button"));
    expectOverride(getByRole("button").className, setting, override);
  });

  it.each([
    ["text size", "--choice-badge-text-size", "text-sm"],
    ["line height", "--choice-badge-line-height", "leading-5"],
    ["horizontal padding", "--choice-badge-padding-x", "px-3"],
    ["vertical padding", "--choice-badge-padding-y", "py-1"],
  ])("lets a caller override the badge's %s", (_family, setting, override) => {
    const { getByText } = render(createElement(Badge, null, "Badge"));
    expectOverride(getByText("Badge").className, setting, override);
  });

  it.each([
    [createElement(Card, null, "Card"), "Card", "--choice-card-radius", "rounded-xl"],
    [createElement(Input, { error: true }), "textbox", "--choice-input-error-border-color", "border-v3-border"],
    [createElement(Input, null), "textbox", "--choice-input-border-width", "border-2"],
    [createElement(Textarea, null), "textbox", "--choice-textarea-disabled-opacity", "disabled:opacity-40"],
    [createElement(Checkbox, null), "checkbox", "--choice-checkbox-radius", "rounded-md"],
    [createElement(Switch, null), "switch", "--choice-switch-disabled-opacity", "disabled:opacity-40"],
    [
      createElement(FormNativeSelect, { options: [{ value: "a", label: "A" }] }),
      "combobox", "--choice-field-disabled-bg", "disabled:bg-white",
    ],
    [
      createElement(InputField, { title: "Input", message: "x", messageTone: "error", inputProps: {} }),
      "textbox", "--choice-input-field-error-bg", "bg-white",
    ],
    [
      createElement(Select, null, createElement(SelectTrigger)),
      "combobox", "--choice-select-trigger-error-border-color", "aria-invalid:border-v3-border",
    ],
    [
      createElement(Select, null, createElement(SelectTrigger)),
      "combobox", "--choice-select-trigger-height", "data-[size=default]:h-8",
    ],
  ] as const)("lets a caller override %s on %s (%s)", (element, target, setting, override) => {
    const { getByRole, getByText } = render(element);
    const node = target === "Card" ? getByText(target) : getByRole(target);
    expectOverride(node.className, setting, override);
  });

  it("lets a caller override the two-button modal corner radius", () => {
    expectOverride(TWO_BUTTON_MODAL_SURFACE, "--choice-modal-radius", "rounded-xl");
  });

  // At 003ad4dee every Badge variant renders text-xs, and both Trigger sizes
  // and both enabled and disabled SelectItems render text-sm.
  it.each(badgeVariants.map((variant) => [variant] as const))("keeps the line height for Badge %s", (variant) => {
    const { getByText } = render(createElement(Badge, { variant }, "Badge"));
    expect(getByText("Badge")).toHaveClass("leading-(--choice-badge-line-height)");
  });

  it.each([undefined, "default", "sm"] as const)("keeps the line height for SelectTrigger %s", (size) => {
    const { getByRole } = render(createElement(Select, null, createElement(SelectTrigger, { size })));
    expect(getByRole("combobox")).toHaveClass("leading-(--choice-select-trigger-line-height)");
  });

  it.each([false, true])("keeps the line height for SelectItem with disabled=%s", (disabled) => {
    const { getByRole } = render(createElement(Select, { open: true },
      createElement(SelectTrigger),
      createElement(SelectContent, null, createElement(SelectItem, { value: "a", disabled }, "Option")),
    ));
    expect(getByRole("option")).toHaveClass("leading-(--choice-select-item-line-height)");
  });

  it.each(["text-base", "text-[length:15px]", "leading-5"])(
    "preserves the baseline line-height override from %s on the split text classes", (className) => {
      const { getByRole, getByText } = render(createElement("div", null,
        createElement(Badge, { className }, "Badge"),
        createElement(Select, { open: true },
          createElement(SelectTrigger, { className }),
          createElement(SelectContent, null, createElement(SelectItem, { value: "a", className }, "Option")),
        ),
      ));
      for (const node of [getByText("Badge"), getByRole("combobox", { hidden: true }), getByRole("option")]) {
        expect(node).toHaveClass(className);
        expect(node.className).not.toContain("leading-(--choice-");
      }
    },
  );
});
