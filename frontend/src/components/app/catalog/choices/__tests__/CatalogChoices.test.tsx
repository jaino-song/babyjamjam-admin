import { render } from "@testing-library/react";
import { INVENTORY_SAMPLE_IDS } from "../../inventory/inventory-checklist";
import { CatalogChoices } from "../CatalogChoices";

it("excludes touch input text from the C14 ladder", () => {
  const { container } = render(<CatalogChoices />);
  const row = container.querySelector('[data-choice-row="C14"]');

  expect(row).toBeInTheDocument();
  expect(row?.querySelector(".text-input-touch")).toBeNull();
});

it("renders token-based text in C14 and gives every cell sample a valid id", () => {
  const { container } = render(<CatalogChoices />);
  const choices = container.querySelector<HTMLElement>('[data-catalog-part="choices"]')!;
  const ladder = choices.querySelector<HTMLElement>('[data-choice-row="C14"]')!;
  expect(ladder.querySelector('[data-catalog-sample^="cell-only/text-ladder/"]')).toBeInTheDocument();
  for (const element of ladder.querySelectorAll("[class]")) {
    expect(element.getAttribute("class")).not.toMatch(/(^|[\s:!])text-\[(length:)?(calc\()?[0-9.]/);
  }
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
