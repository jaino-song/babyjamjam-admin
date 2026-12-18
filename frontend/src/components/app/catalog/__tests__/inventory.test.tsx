import { fireEvent, render, screen, within } from "@testing-library/react";
import { toast } from "@/hooks/use-toast";
import { DesktopCatalog } from "../DesktopCatalog";
import { catalogCopy } from "../catalog-sample-content";
import { INVENTORY_SAMPLE_IDS } from "../inventory/inventory-checklist";

jest.mock("../CatalogReadout", () => ({ CatalogReadout: () => null }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));

const importsByException: Record<string, string> = {
  "app-ui-form-chip": "@/components/app/ui/form-section",
  "app-ui-form-native-select": "@/components/app/ui/form-section",
  "app-ui-form-switch-row": "@/components/app/ui/form-section",
  "app-ui-form-text-input": "@/components/app/ui/form-section",
  "app-ui-form-text-input-with-suffix": "@/components/app/ui/form-section",
  "app-ui-status-pill": "@/components/app/ui/status-badge",
  "ui-app-content-card": "@/components/ui/app-surface",
  "ui-toaster": "@/hooks/use-toast",
  "v3-form-card": "@/components/app/v3/FormCard",
  "v3-info-card": "@/components/app/v3/InfoCard",
  "v3-quick-action-button": "@/components/app/v3/QuickActionButton",
  "v3-stat-mini": "@/components/app/v3/StatMini",
  "v3-status-badge": "@/components/app/v3/StatusBadge",
};

it("renders each inventory family and each documented sample with its import path", () => {
  const { container } = render(<DesktopCatalog />);
  const inventory = container.querySelector<HTMLElement>('[data-catalog-part="inventory"]')!;
  const samples = [...inventory.querySelectorAll<HTMLElement>("[data-catalog-sample]")];
  const sampleIds = samples.map((sample) => sample.dataset.catalogSample!);

  expect([...new Set(INVENTORY_SAMPLE_IDS)]).toHaveLength(INVENTORY_SAMPLE_IDS.length);
  expect([...sampleIds].sort()).toEqual([...INVENTORY_SAMPLE_IDS].sort());

  const families = ["button", "input", "card", "badge", "toast", "overlay"];
  expect(inventory.querySelectorAll(":scope > section")).toHaveLength(families.length);
  for (const family of families) {
    const first = inventory.querySelector('[data-catalog-sample^="' + family + '/"]');
    expect(first?.closest("section")).toBeInTheDocument();
  }

  for (const sample of samples) {
    const component = sample.dataset.catalogSample!.split("/")[1];
    const importPath = importsByException[component] ?? "@/components/" + component
      .replace(/^app-ui-/, "app/ui/")
      .replace(/^ui-/, "ui/");
    expect(sample.firstElementChild).toHaveAttribute("data-catalog-sample-body");
    expect(within(sample).getByText(importPath)).toBeVisible();
  }
});

it("marks only enabled overlay triggers and keeps overlays closed at rest", () => {
  const { container } = render(<DesktopCatalog />);
  const triggers = [...container.querySelectorAll('button[data-slot="select-trigger"], button[aria-haspopup="dialog"]')];

  expect(screen.getByRole("button", { name: catalogCopy.dialogOpen })).toHaveAttribute("data-catalog-opener");
  expect(triggers.length).toBeGreaterThan(1);
  for (const trigger of triggers) {
    if (trigger.hasAttribute("disabled")) expect(trigger).not.toHaveAttribute("data-catalog-opener");
    else expect(trigger).toHaveAttribute("data-catalog-opener");
  }

  expect(document.querySelector('[role="dialog"], [role="listbox"], [role="menu"]')).toBeNull();
  expect(container.querySelectorAll('[data-catalog-sample^="toast/"] button[data-catalog-toast]').length)
    .toBe(container.querySelectorAll('[data-catalog-sample^="toast/"]').length);
});

it("uses the default toast duration and omits the title for description-only samples", () => {
  const toastMock = jest.mocked(toast);
  const { container } = render(<DesktopCatalog />);
  const samples = container.querySelectorAll<HTMLElement>('[data-catalog-sample^="toast/"]');

  for (const [index, sample] of [...samples].entries()) {
    const trigger = within(sample).getByRole("button", { name: catalogCopy.toastButton });
    expect(trigger).toHaveAttribute("data-catalog-toast");
    fireEvent.click(trigger);
    expect(toastMock).toHaveBeenCalledTimes(index + 1);

    const [options] = toastMock.mock.calls[index];
    expect(options).not.toHaveProperty("duration");
    if (sample.dataset.catalogSample?.endsWith("/description-only")) {
      expect(options).toHaveProperty("description", expect.any(String));
      expect(options).not.toHaveProperty("title");
    }
  }
});
