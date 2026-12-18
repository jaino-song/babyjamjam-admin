import { createElement, type ComponentProps } from "react";
import { cleanup, render } from "@testing-library/react/pure";

import { FormNativeSelect, FormTextInput } from "@/components/app/ui/form-section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardShell } from "@/components/ui/card-shell";
import { Input, V3_INPUT_CONTROL_CLASS_NAME } from "@/components/ui/input";
import { Select, SelectTrigger } from "@/components/ui/select";
import { SurfaceCard } from "@/components/ui/surface-card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

function choiceClass(classes: string, setting: string) {
  return classes.split(/\s+/).find((className) => className.includes(`${setting})`));
}

const badgeVariants = [
  undefined, null, "default", "secondary", "destructive", "outline", "ghost", "link",
  "success", "warning", "info", "v3", "v3-active", "v3-pending", "v3-expired", "v3-info",
] as const satisfies readonly ComponentProps<typeof Badge>["variant"][];

describe("desktop catalog choice settings and Tailwind merging", () => {
  afterEach(() => {
    const choiceSettingPrefix = "--choice";
    try {
      expect(document.body.querySelector(`[class*="family-name:${choiceSettingPrefix}"]`)).toBeNull();
    } finally {
      cleanup();
    }
  });

  // Today's rendered font classes, measured at af73b173b with the real cn().
  it.each([
    ["SelectTrigger", createElement(Select, null, createElement(SelectTrigger)), "combobox", ["font-normal"]],
    ["Input v3", createElement(Input, { variant: "v3" }), "textbox", ["font-[Pretendard]"]],
    ["Input v3-pill", createElement(Input, { variant: "v3-pill" }), "textbox", ["font-[Pretendard]"]],
    ["Textarea", createElement(Textarea), "textbox", ["font-[Pretendard]"]],
    ["FormTextInput", createElement(FormTextInput), "textbox", ["font-medium"]],
    [
      "FormNativeSelect",
      createElement(FormNativeSelect, { options: [{ value: "a", label: "A" }] }),
      "combobox",
      ["font-medium"],
    ],
  ] as const)("preserves the baseline font classes for %s", (_field, element, role, expected) => {
    const { getByRole } = render(element);
    const fontClasses = Array.from(getByRole(role).classList).filter((className) => className.startsWith("font-"));
    expect(fontClasses).toEqual(expected);
  });

  it.each([
    ["radius", "--choice-field-radius", "rounded-xl"],
    ["height", "--choice-field-height", "h-8"],
    ["min height", "--choice-field-min-height", "min-h-0"],
  ])("lets a caller override the field's %s", (_family, setting, override) => {
    const existing = choiceClass(V3_INPUT_CONTROL_CLASS_NAME, setting);
    expect(existing).toBeDefined();
    expect(cn(existing, override)).toBe(override);
  });

  const buttonFamilies = [
    ["background", "positive", "--choice-button-primary-bg", "bg-white"],
    ["hover background", "positive", "--choice-button-primary-hover-bg", "hover:bg-white"],
    ["text color", "outline", "--choice-button-outline-fg", "text-v3-dark"],
    ["hover text color", "outline", "--choice-button-outline-hover-fg", "hover:text-v3-dark"],
    ["border width", "outline", "--choice-button-outline-border-width", "border-2"],
    ["border color", "outline", "--choice-button-outline-border-color", "border-v3-border"],
    ["shadow", "positive", "--choice-button-primary-shadow", "shadow-none"],
    ["hover shadow", "positive", "--choice-button-primary-hover-shadow", "hover:shadow-none"],
    ["hover lift", "positive", "--choice-button-primary-hover-lift", "hover:translate-y-0"],
    ["font weight", "positive", "--choice-button-font-weight", "font-bold"],
  ] as const;

  it.each(buttonFamilies)("lets a caller override the button's %s", (_family, variant, setting, override) => {
    const { getByRole } = render(createElement(Button, { variant }, "Button"));
    const existing = choiceClass(getByRole("button").className, setting);
    expect(existing).toBeDefined();
    expect(cn(existing, override)).toBe(override);
  });

  it.each([
    ["text size", "--choice-badge-text-size", "text-sm"],
    ["line height", "--choice-badge-line-height", "leading-5"],
    ["horizontal padding", "--choice-badge-padding-x", "px-2"],
    ["vertical padding", "--choice-badge-padding-y", "py-1"],
  ])("lets a caller override the badge's %s", (_family, setting, override) => {
    const { getByText } = render(createElement(Badge, null, "Badge"));
    const existing = choiceClass(getByText("Badge").className, setting);
    expect(existing).toBeDefined();
    expect(cn(existing, override)).toBe(override);
  });

  it.each([
    ["disabled opacity", "--choice-input-disabled-opacity", "disabled:opacity-40"],
    ["error border color", "--choice-input-error-border-color", "border-v3-border"],
  ])("lets a caller override the input's %s", (_family, setting, override) => {
    const { getByRole } = render(createElement(Input, { error: true }));
    const existing = choiceClass(getByRole("textbox").className, setting);
    expect(existing).toBeDefined();
    expect(cn(existing, override)).toBe(override);
  });

  it("merges the select's invalid border with a caller's invalid border", () => {
    const { getByRole } = render(createElement(Select, null, createElement(SelectTrigger)));
    const existing = choiceClass(getByRole("combobox").className, "--choice-select-trigger-error-border-color");
    expect(existing).toBeDefined();
    expect(cn(existing, "aria-invalid:border-v3-border")).toBe("aria-invalid:border-v3-border");
  });

  it("keeps SurfaceCard's radius when CardShell has its own radius", () => {
    const surfaceProps = { animated: false, children: "Surface" };
    const { getByText } = render(createElement("div", null,
      createElement(CardShell, { animated: false }, "Shell"),
      createElement(SurfaceCard, surfaceProps),
    ));
    const shell = getByText("Shell");
    const surface = getByText("Surface").closest('[data-source-component="SurfaceCard"]')!;
    expect(choiceClass(shell.className, "--choice-card-shell-radius")).toBeDefined();
    expect(choiceClass(surface.className, "--choice-surface-card-radius")).toBeDefined();
    expect(choiceClass(surface.className, "--choice-card-shell-radius")).toBeUndefined();
  });

  it.each(["outline", "neutral"] as const)("lets the %s border width beat the button base", (variant) => {
    const { getByRole } = render(createElement(Button, { variant }, "Button"));
    const button = getByRole("button");
    expect(choiceClass(button.className, "--choice-button-outline-border-width")).toBeDefined();
    expect(button).not.toHaveClass("border-2");
  });

  // At the baseline all badge variants carry text-xs; only default Input carries text-sm.
  it.each(badgeVariants.map((variant) => [variant] as const))("keeps the badge line height for variant %s", (variant) => {
    const { getByText } = render(createElement(Badge, { variant }, "Badge"));
    expect(choiceClass(getByText("Badge").className, "--choice-badge-line-height")).toBeDefined();
  });

  it.each([
    [undefined, true], ["default", true], ["v3", false], ["v3-pill", false], [null, false],
  ] as const)("preserves the baseline input line height for variant %s", (variant, setsLineHeight) => {
    const { getByRole } = render(createElement(Input, { variant }));
    const classes = getByRole("textbox").className;
    if (setsLineHeight) {
      expect(choiceClass(classes, "--choice-input-line-height")).toBeDefined();
    } else {
      expect(classes).not.toContain("leading-(--choice-");
    }
  });

  it.each(["text-base", "text-[length:15px]", "leading-5"])(
    "drops the badge line-height setting when a caller uses %s", (className) => {
      const { getByText } = render(createElement(Badge, { className }, "Badge"));
      expect(getByText("Badge")).toHaveClass(className);
      expect(choiceClass(getByText("Badge").className, "--choice-badge-line-height")).toBeUndefined();
    },
  );
});
