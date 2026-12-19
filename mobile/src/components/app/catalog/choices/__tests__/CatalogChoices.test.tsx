import { render } from "@testing-library/react";
import { INVENTORY_SAMPLE_IDS } from "../../inventory/inventory-checklist";
import { CatalogChoices } from "../CatalogChoices";

it("narrows focus in each C8 candidate cell except today", () => {
  const { container } = render(<CatalogChoices />);
  const row = container.querySelector('[data-choice-row="C8"]')!;
  const cells = row.querySelectorAll("[data-choice-cell]");
  expect(cells).toHaveLength(8);
  for (const cell of cells) {
    if (cell.getAttribute("data-choice-cell") === "today") {
      expect(cell).not.toHaveAttribute("data-choice-focus");
    } else {
      expect(cell).toHaveAttribute("data-choice-focus", "narrow");
    }
  }
});

it("gives every cell sample a valid id", () => {
  const { container } = render(<CatalogChoices />);
  const choices = container.querySelector<HTMLElement>('[data-catalog-part="choices"]')!;
  const inventory = new Set<string>(INVENTORY_SAMPLE_IDS);
  const cells = choices.querySelectorAll("[data-choice-cell]");
  expect(cells.length).toBeGreaterThan(0);
  for (const cell of cells) {
    const ids = [...cell.querySelectorAll<HTMLElement>("[data-catalog-sample]")]
      .map((sample) => sample.dataset.catalogSample!);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id.split("/")).toHaveLength(5);
      expect(id.startsWith("cell-only/") || inventory.has(id)).toBe(true);
    }
  }
});

it("shows the filled pill input in all three C4 cells", () => {
  const { container } = render(<CatalogChoices />);
  const cells = container.querySelectorAll('[data-choice-row="C4"] [data-choice-cell]');
  expect(cells).toHaveLength(3);
  for (const cell of cells) {
    expect(cell.querySelector('[data-catalog-sample="input/ui-input/v3-pill/-/filled"] input')).toBeInTheDocument();
  }
});
