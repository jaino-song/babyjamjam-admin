import { fireEvent, render, screen, within } from "@testing-library/react";
import { setToasterLook } from "@/components/ui/toaster-look";
import { catalogChoiceCopy } from "../../catalog-sample-content";
import { catalogPretendard } from "../../choices/catalog-fonts";
import { DESKTOP_CHOICE_ROWS, type ChoiceRowSpec } from "../../choices/choice-candidates";
import choices from "../../choices/choices.module.css";
import { demoContent } from "../demo-content";
import { DesktopDemoShell } from "../DesktopDemoShell";

jest.mock("@/components/ui/toaster-look", () => ({ setToasterLook: jest.fn() }));

const root = document.documentElement;
function rootState() {
  return { style: root.getAttribute("style"), attributes: root.getAttributeNames().sort() };
}

function option(id: ChoiceRowSpec["id"], candidate: string, facet = 0) {
  const group = document.querySelector<HTMLElement>(
    `[data-demo-choice-row="${id}"][data-demo-choice-facet="${facet}"]`,
  )!;
  return within(group).getAllByRole("button")
    .find((button) => button.getAttribute("data-demo-choice-option") === candidate)!;
}

beforeEach(() => {
  jest.clearAllMocks();
  root.style.setProperty("--seeded", "1");
  root.setAttribute("data-seeded", "original");
});

afterEach(() => {
  root.style.removeProperty("--seeded");
  root.removeAttribute("data-seeded");
});

it("offers exactly one labelled group per facet, in order, with distinct option titles", () => {
  render(<DesktopDemoShell><div>Child route</div></DesktopDemoShell>);
  const groups = screen.getAllByRole("group");
  const facets = DESKTOP_CHOICE_ROWS.flatMap((row) => row.facets.map((facet, index) => ({ row, facet, index })));
  expect(groups).toHaveLength(facets.length);
  facets.forEach(({ row, facet, index }, groupIndex) => {
    const group = groups[groupIndex];
    expect(group).toHaveAccessibleName(`${row.title} ${facet.title}`);
    expect(group).toHaveAttribute("data-demo-choice-row", row.id);
    expect(group).toHaveAttribute("data-demo-choice-facet", String(index));
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("data-demo-choice-option")))
      .toEqual(facet.candidates.map(({ id }) => id));
    expect(buttons[0]).toHaveAttribute("data-demo-choice-option", "today");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(new Set(buttons.map((button) => button.textContent)).size).toBe(buttons.length);
    facet.candidates.forEach((candidate, optionIndex) => {
      const button = buttons[optionIndex];
      const segments = candidate.label.split(" · ");
      const detail = segments.findIndex((part) => part === catalogChoiceCopy.drawn || part.includes(": ") || part.includes('="'));
      expect(button).toHaveAccessibleName(segments.slice(0, detail < 0 ? undefined : detail).join(" · "));
      expect(button).toHaveAttribute("title", candidate.label);
      expect(candidate.label).not.toContain(demoContent.bar.scopeMark);
      if (row.id === "C15" || (row.scope === "cell" && candidate.attributes)) {
        expect(button).toHaveTextContent(demoContent.bar.scopeMark);
      } else {
        expect(button).not.toHaveTextContent(demoContent.bar.scopeMark);
      }
    });
  });
  expect(screen.getByText(
    "Settings apply to the whole window, sidebar and header included. Marked looks apply only to the page content, not to dialogs, dropdowns or toasts. C14 stops only text sizes that come from the text scale.",
  )).toBeInTheDocument();
});

it("applies choices on click, keeps state across child routes and scopes drawn looks to content", () => {
  const { container, rerender } = render(<DesktopDemoShell><div>First child</div></DesktopDemoShell>);
  const radius = option("C1", "radius-20");
  fireEvent.focus(radius);
  expect(radius).toHaveAttribute("aria-pressed", "false");
  expect(root.style.getPropertyValue("--choice-card-radius")).toBe("");
  fireEvent.click(radius);

  const candidate = DESKTOP_CHOICE_ROWS.find(({ id }) => id === "C1")!.facets[0].candidates
    .find(({ id }) => id === "radius-20")!;
  for (const [name, value] of Object.entries(candidate.values)) {
    expect(root.style.getPropertyValue(name)).toBe(value);
  }
  expect(screen.getByText(candidate.label)).toBeInTheDocument();
  fireEvent.click(option("C2", "fill"));
  const scope = container.querySelector("[data-demo-scope]")!;
  expect(scope).toHaveAttribute("data-choice-card-surface", "fill");
  expect(root).not.toHaveAttribute("data-choice-card-surface");
  expect(scope).toHaveClass(choices.cell, catalogPretendard.variable);
  expect(scope).not.toContainElement(radius);
  for (const link of screen.getAllByRole("link")) expect(scope).not.toContainElement(link);

  rerender(<DesktopDemoShell><div>Second child</div></DesktopDemoShell>);
  expect(scope).toHaveTextContent("Second child");
  expect(radius).toHaveAttribute("aria-pressed", "true");
  expect(scope).toHaveAttribute("data-choice-card-surface", "fill");
  expect(root.style.getPropertyValue("--choice-card-radius")).toBe("20px");
});

it("removes only shell changes on reset and unmount, and starts at today on remount", () => {
  const initial = rootState();
  const { container, unmount } = render(<DesktopDemoShell><div>Child route</div></DesktopDemoShell>);
  fireEvent.click(option("C1", "radius-28"));
  fireEvent.click(option("C2", "fill"));
  fireEvent.click(option("C6", "size-13-medium"));
  fireEvent.click(option("C13", "bar"));
  expect(root).toHaveAttribute("data-choice-field-weight", "500");
  expect(setToasterLook).toHaveBeenLastCalledWith("bar");
  fireEvent.click(option("C6", "touch-16", 1));
  expect(root).not.toHaveAttribute("data-choice-field-weight");
  expect(root).toHaveAttribute("data-choice-touch-text", "16");

  fireEvent.click(container.querySelector<HTMLElement>("[data-demo-reset]")!);
  expect(container.querySelector("[data-demo-scope]")).not.toHaveAttribute("data-choice-card-surface");
  expect(rootState()).toEqual(initial);
  expect(root).toHaveAttribute("data-seeded", "original");
  expect(setToasterLook).toHaveBeenLastCalledWith(null);

  fireEvent.click(option("C6", "size-13-medium"));
  fireEvent.click(option("C13", "bar"));
  unmount();
  expect(rootState()).toEqual(initial);
  expect(root).toHaveAttribute("data-seeded", "original");
  expect(setToasterLook).toHaveBeenLastCalledWith(null);

  const remount = render(<DesktopDemoShell><div>New visit</div></DesktopDemoShell>);
  for (const button of remount.container.querySelectorAll('[data-demo-choice-option="today"]')) {
    expect(button).toHaveAttribute("aria-pressed", "true");
  }
});

it("positions the scroll root to contain the form's hidden absolute controls", () => {
  const { container } = render(<DesktopDemoShell><div>Child route</div></DesktopDemoShell>);
  expect(container.firstElementChild).toHaveClass("relative", "overflow-y-auto");
});

it("cleans up the combined badge line height on reset, unmount and remount", () => {
  const property = "--catalog-badge-line-height-floor";
  const { container, unmount } = render(<DesktopDemoShell><div>Child route</div></DesktopDemoShell>);
  const chooseBoth = () => {
    fireEvent.click(option("C3", "size-12"));
    fireEvent.click(option("C14", "minimum-12"));
    expect(root.style.getPropertyValue(property)).toBe("16px");
  };
  chooseBoth();
  fireEvent.click(container.querySelector<HTMLElement>("[data-demo-reset]")!);
  expect(root.style.getPropertyValue(property)).toBe("");
  chooseBoth();
  unmount();
  expect(root.style.getPropertyValue(property)).toBe("");
  render(<DesktopDemoShell><div>New visit</div></DesktopDemoShell>);
  expect(root.style.getPropertyValue(property)).toBe("");
});
