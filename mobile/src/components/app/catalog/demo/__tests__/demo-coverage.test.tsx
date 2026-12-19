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
  "--choice-select-item-line-height",
  // These three settings are consumed by redesign.css, never by a utility on the element.
  "--choice-list-card-radius",
  "--choice-sheet-info-card-radius",
  "--choice-stat-mini-compact-radius",
];

it("renders every registry setting in at least one demo screen", () => {
  const redesignTargets = new Map([
    ["--choice-list-card-radius", ".list-card"],
    ["--choice-sheet-info-card-radius", ".info-card"],
    ["--choice-stat-mini-compact-radius", ".mini-stat"],
  ]);
  const coverage = new Map<string, Set<string>>();
  function collect(page: string, portal?: { label: string; element: HTMLElement }) {
    for (const [name, selector] of redesignTargets) {
      if (document.body.querySelector(selector)) {
        const matches = coverage.get(name) ?? new Set<string>();
        matches.add(`${page}: ${selector} (redesign.css)`);
        coverage.set(name, matches);
      }
    }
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
  collect("feedback", { label: "MobileTwoButtonModal", element: modal });
  fireEvent.click(within(modal).getByRole("button", { name: copy.modalConfirm }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  const missing = CHOICE_SETTINGS.map(({ name }) => name)
    .filter((name) => !exemptions.includes(name) && !coverage.has(name));
  if (process.env.DEMO_PRINT_COVERAGE === "1") {
    process.stdout.write(CHOICE_SETTINGS.map(({ name }) =>
      `${name} → ${Array.from(coverage.get(name) ?? ["exempt"]).join("; ")}`).join("\n") + "\n");
  }
  expect(missing).toEqual([]);
  for (const name of redesignTargets.keys()) expect(coverage.has(name)).toBe(true);
});

it("marks the eligible content cards, badges and every invalid field", () => {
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

  const cardMarkSelector = '[data-demo-kind="content-card"]';
  const cardMarkChildren = Array.from(container.querySelectorAll(`${cardMarkSelector} > *`));
  expect(cardMarkChildren.length).toBeGreaterThan(0);
  // The radius class distinguishes Card from other surfaces with the bg-card utility.
  const cardShape = '.bg-card[class~="rounded-(--choice-card-radius)"]';
  const infoCardShape = '[data-source-component="InfoCard"]:not(.info-card)';
  const cardSelector = `${cardShape}, ${infoCardShape}`;
  const invalidCardMarkChildren = cardMarkChildren.filter((child) => !child.matches(cardSelector)).map(elementName);
  expect(invalidCardMarkChildren).toEqual([]);

  const cards = Array.from(container.querySelectorAll(cardSelector));
  expect(cards.length).toBeGreaterThan(0);
  const unmarkedCards = cards.filter((card) => !card.parentElement?.matches(cardMarkSelector)).map(elementName);
  expect(unmarkedCards).toEqual([]);
  expect(container.querySelector(`${cardMarkSelector} > ${cardShape}`)).toBeInTheDocument();
  expect(container.querySelector(`${cardMarkSelector} > ${infoCardShape}`)).toBeInTheDocument();

  const badgeSelectors = {
    "status-badge": String.raw`span.rounded-\[50px\][class~="text-(length:--choice-status-badge-text-size)"]`,
    "tag-pill": '[data-slot="tag-pill"][class~="text-(length:--choice-tag-pill-text-size)"]',
  };
  for (const [kind, badgeSelector] of Object.entries(badgeSelectors)) {
    const badgeMarkChildren = Array.from(container.querySelectorAll(`[data-demo-kind="${kind}"] > *`));
    expect(badgeMarkChildren.length).toBeGreaterThan(0);
    const invalidBadgeMarkChildren = badgeMarkChildren.filter((child) => !child.matches(badgeSelector)).map(elementName);
    expect(invalidBadgeMarkChildren).toEqual([]);
    expect(badgeMarkChildren).toHaveLength(2);
  }

  const singleChildMarks = Array.from(container.querySelectorAll(
    ':is([data-demo-kind="content-card"], [data-demo-kind="status-badge"], [data-demo-kind="tag-pill"])',
  ));
  expect(singleChildMarks.length).toBeGreaterThan(0);
  const marksWithWrongChildCount = singleChildMarks.filter((mark) => mark.childElementCount !== 1)
    .map((mark) => ({ kind: mark.getAttribute("data-demo-kind"), children: Array.from(mark.children, elementName) }));
  expect(marksWithWrongChildCount).toEqual([]);

  const errorMarkSelector = '[data-demo-kind="error-field"]';
  const errors = Array.from(container.querySelectorAll('[aria-invalid="true"]'));
  expect(errors).toHaveLength(3);
  const unmarkedErrors = errors.filter((field) => !field.closest(errorMarkSelector)).map(elementName);
  expect(unmarkedErrors).toEqual([]);

  // Radix Select may render a hidden native select alongside the marked trigger.
  const errorMarks = Array.from(container.querySelectorAll(errorMarkSelector));
  expect(errorMarks.length).toBeGreaterThan(0);
  const invalidErrorMarks = errorMarks.filter((mark) => mark.querySelectorAll('[aria-invalid="true"]').length !== 1)
    .map((mark) => ({ mark: elementName(mark), children: Array.from(mark.children, elementName) }));
  expect(invalidErrorMarks).toEqual([]);
});
