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
