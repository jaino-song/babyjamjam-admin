import { fireEvent, render, screen, within } from "@testing-library/react";
import { CHOICE_SETTINGS } from "../../choice-settings";
import { demoContent } from "../demo-content";
import { DemoDetailScreen } from "../DemoDetailScreen";
import { DemoFeedbackScreen } from "../DemoFeedbackScreen";
import { DemoFormScreen } from "../DemoFormScreen";
import { DemoListScreen } from "../DemoListScreen";

const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  // Radix measures checkbox and switch controls when they belong to a form.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const exemptions = [
  // The toaster's own tests exercise its card look.
  "--choice-toast-card-radius",
  // Select content and items are rendered only when the Radix dropdown portal opens.
  "--choice-select-content-radius",
  "--choice-select-item-radius",
  "--choice-select-item-text-size",
];

it("renders every registry setting in at least one demo screen", () => {
  const coverage = new Map<string, Set<string>>();
  function collect(page: string, portal?: { label: string; element: HTMLElement }) {
    const elements = Array.from(document.body.querySelectorAll<HTMLElement>("[class]"));
    for (const { name } of CHOICE_SETTINGS) {
      const token = new RegExp(`${name}(?![\\w-])`);
      for (const element of elements) {
        if (!token.test(element.getAttribute("class") ?? "")) continue;
        const component = element.dataset.sourceComponent ?? element.dataset.slot
          ?? element.getAttribute("role") ?? element.tagName.toLowerCase();
        const owner = element.dataset.component;
        const location = portal?.element.contains(element) ? `${page}/${portal.label}` : page;
        const matches = coverage.get(name) ?? new Set<string>();
        matches.add(`${location}: ${component}${owner ? ` (${owner})` : ""}`);
        coverage.set(name, matches);
      }
    }
  }

  for (const [page, Screen] of [
    ["list", DemoListScreen], ["detail", DemoDetailScreen], ["form", DemoFormScreen],
  ] as const) {
    const { unmount } = render(<Screen />);
    collect(page);
    unmount();
  }

  render(<DemoFeedbackScreen />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  collect("feedback");
  const copy = demoContent.feedback;
  fireEvent.click(screen.getByRole("button", { name: copy.openDialog }));
  const dialog = screen.getByRole("dialog", { name: copy.dialogTitle });
  collect("feedback", { label: "Dialog", element: dialog });
  fireEvent.click(within(dialog).getByRole("button", { name: demoContent.actions.cancel }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: copy.openModal }));
  const modal = screen.getByRole("dialog", { name: copy.modalTitle });
  collect("feedback", { label: "TwoButtonModal", element: modal });
  fireEvent.click(within(modal).getByRole("button", { name: copy.modalConfirm }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  const missing = CHOICE_SETTINGS.map(({ name }) => name)
    .filter((name) => !exemptions.includes(name) && !coverage.has(name));
  if (process.env.DEMO_PRINT_COVERAGE === "1") {
    process.stdout.write(CHOICE_SETTINGS.map(({ name }) =>
      `${name} → ${Array.from(coverage.get(name) ?? ["exempt"]).join("; ")}`).join("\n") + "\n");
  }
  expect(missing).toEqual([]);
});

it("places every drawn-look mark on the element its selector needs", () => {
  const { container } = render(
    <>
      <DemoListScreen />
      <DemoDetailScreen />
      <DemoFormScreen />
      <DemoFeedbackScreen />
    </>,
  );

  const elementName = (element: Element) =>
    element.getAttribute("data-component") || element.getAttribute("class") || element.localName;

  const markKinds = ["content-card", "status-badge", "tag-pill", "error-field"];
  const marks = container.querySelectorAll("[data-demo-kind]");
  expect(marks.length).toBeGreaterThan(0);
  for (const mark of marks) {
    const kind = mark.getAttribute("data-demo-kind");
    expect(markKinds).toContain(kind);
    // Error styles match descendants. A Radix Select adds a hidden native select beside its trigger.
    if (kind !== "error-field") {
      expect(mark.children).toHaveLength(1);
    }
  }

  const cardMarkSelector = '[data-demo-kind="content-card"]';
  const cardMarkChildren = Array.from(container.querySelectorAll(`${cardMarkSelector} > *`));
  expect(cardMarkChildren.length).toBeGreaterThan(0);
  const expectedCards = {
    // Card and CardShell both emit source "Card", with distinct radius classes.
    Card: '[data-source-component="Card"][class*="var(--choice-card-radius)"]',
    CardShell: '[data-source-component="Card"][class*="var(--choice-card-shell-radius)"]',
    // SurfaceCard and InfoCard forward their own source names to their underlying roots.
    SurfaceCard: '[data-source-component="SurfaceCard"]',
    InfoCard: '[data-source-component="InfoCard"]',
    // AppContentCard's default variant emits its own radius class on the root.
    AppContentCard: '[data-source-component="AppContentCard"][class*="var(--choice-content-card-radius)"]',
  };
  const cardSelector = Object.values(expectedCards).join(", ");
  const invalidCardMarkChildren = cardMarkChildren.filter((child) => !child.matches(cardSelector)).map(elementName);
  expect(invalidCardMarkChildren).toEqual([]);

  expect(Object.entries(expectedCards)
    .filter(([, selector]) => !cardMarkChildren.some((child) => child.matches(selector)))
    .map(([name]) => name)).toEqual([]);

  const cards = Array.from(container.querySelectorAll(cardSelector));
  expect(cards.length).toBeGreaterThan(0);
  const unmarkedCards = cards.filter((card) => !card.parentElement?.matches(cardMarkSelector)).map(elementName);
  expect(unmarkedCards).toEqual([]);

  for (const kind of ["status-badge", "tag-pill"]) {
    const markSelector = `[data-demo-kind="${kind}"]`;
    const rootSelector = `[data-slot="${kind}"]`;

    // Both components use the setting-backed text size for sm/default and a fixed size for lg.
    const smallOrDefault = `${rootSelector}[class*="var(--choice-${kind}-text-size)"]`;
    const badges = container.querySelectorAll(smallOrDefault);
    expect(badges.length).toBeGreaterThanOrEqual(2);

    const badgeMarkChildren = Array.from(container.querySelectorAll(`${markSelector} > *`));
    expect(badgeMarkChildren.length).toBeGreaterThanOrEqual(2);
    const invalidBadgeMarkChildren = badgeMarkChildren.filter((child) => !child.matches(smallOrDefault)).map(elementName);
    expect(invalidBadgeMarkChildren).toEqual([]);

    for (const badge of badges) {
      expect(badge.parentElement).toHaveAttribute("data-demo-kind", kind);
    }
  }

  const errorMarkSelector = '[data-demo-kind="error-field"]';
  const invalidFields = Array.from(container.querySelectorAll('[aria-invalid="true"]'));
  expect(invalidFields.length).toBeGreaterThanOrEqual(3);
  expect(invalidFields.filter((field) => !field.closest(errorMarkSelector))
    .map((field) => field.id)).toEqual([]);
  const errorMarks = container.querySelectorAll(errorMarkSelector);
  expect(errorMarks.length).toBeGreaterThan(0);
  for (const mark of errorMarks) {
    expect(mark.querySelector('input, textarea, select, [data-slot="select-trigger"]')).toBeInTheDocument();
  }
});
