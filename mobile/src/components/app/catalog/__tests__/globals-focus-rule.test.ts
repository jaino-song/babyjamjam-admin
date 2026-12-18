import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { render } from "@testing-library/react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectTrigger } from "@/components/ui/select";

const atoms = ['[data-slot="button"]', '[role="checkbox"]', '[data-slot="select-trigger"]'];
const globals = readFileSync(resolve(__dirname, "../../../../app/globals.css"), "utf8");
const focus = "*:focus-visible:not(input):not(select):not(textarea)";

describe("mobile global focus rule", () => {
  it("replaces the original rule in place with the two unlayered focus rules", () => {
    const before = 'sans-serif;\n}\n\n/* Focus visible styles - exclude form elements (they have their own focus indicators) */';
    const after = "\n\n/* ========================================\n   Utility Classes";
    const rules = [
      `${focus}:not(:where([data-choice-focus="narrow"] :is(${atoms.join(", ")}))) {\n` +
        "  outline: 2px solid hsl(var(--primary));\n  outline-offset: 2px;\n}",
      `${focus}:not(:where([data-choice-focus="narrow"] *)) {\n  border-radius: 28px;\n}`,
    ];
    expect(globals).toContain(`${before}\n${rules.join("\n\n")}${after}`);
    expect(globals).not.toContain(`${focus} {`);
  });

  it("exports the same atom selectors, in order, for the catalog", () => {
    const { NARROW_FOCUS_ATOM_SELECTORS } = jest.requireActual<typeof import("../choice-settings")>(
      "../choice-settings",
    );
    expect(NARROW_FOCUS_ATOM_SELECTORS).toEqual(atoms);
  });

  it.each([
    [atoms[0], createElement(Button, null, "Button"), "focus-visible:ring-2"],
    [atoms[1], createElement(Checkbox), "focus-visible:ring-2"],
    [atoms[2], createElement(Select, null, createElement(SelectTrigger)), "focus-visible:ring-[3px]"],
  ] as const)("keeps a focus ring on %s", (selector, element, ringClass) => {
    const { container } = render(element);
    expect(container.querySelector(selector)).toHaveClass(ringClass);
  });
});
