import { fireEvent, render, screen, within } from "@testing-library/react";
import { setToasterLook } from "@/components/ui/toaster-look";
import { catalogChoiceCopy } from "../../catalog-sample-content";
import { catalogPretendard } from "../../choices/catalog-fonts";
import { MOBILE_CHOICE_ROWS, type ChoiceRowSpec } from "../../choices/choice-candidates";
import choices from "../../choices/choices.module.css";
import { demoContent } from "../demo-content";
import { MobileDemoShell } from "../MobileDemoShell";

jest.mock("@/components/ui/toaster-look", () => ({ setToasterLook: jest.fn() }));

const root = document.documentElement;
function rootState() {
  return { style: root.getAttribute("style"), attributes: root.getAttributeNames().sort() };
}

function openBar() {
  const toggle = document.querySelector<HTMLButtonElement>("[data-demo-bar-toggle]")!;
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(panel).not.toBeVisible();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(panel).toBeVisible();
  return toggle;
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
  render(<MobileDemoShell><div>Child route</div></MobileDemoShell>);
  openBar();
  const groups = screen.getAllByRole("group");
  const facets = MOBILE_CHOICE_ROWS.flatMap((row) => row.facets.map((facet, index) => ({ row, facet, index })));
  expect(facets.length).toBeGreaterThan(0);
  expect(groups).toHaveLength(facets.length);
  facets.forEach(({ row, facet, index }, groupIndex) => {
    const group = groups[groupIndex];
    expect(group).toHaveAccessibleName(`${row.title} ${facet.title}`);
    expect(group).toHaveAttribute("data-demo-choice-row", row.id);
    expect(group).toHaveAttribute("data-demo-choice-facet", String(index));
    const buttons = within(group).getAllByRole("button");
    expect(facet.candidates.length).toBeGreaterThan(0);
    expect(buttons.map((button) => button.getAttribute("data-demo-choice-option")))
      .toEqual(facet.candidates.map(({ id }) => id));
    expect(buttons[0]).toHaveAttribute("data-demo-choice-option", "today");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "true");
    expect(new Set(buttons.map((button) => button.textContent)).size).toBe(buttons.length);
    facet.candidates.forEach((candidate, optionIndex) => {
      const button = buttons[optionIndex];
      const segments = candidate.label.split(" · ");
      const detail = segments.findIndex((part) => part === catalogChoiceCopy.drawn || part.includes(": ") || part.includes("="));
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
    "Settings apply to the whole window. Marked looks apply only to the page content, not to dialogs, dropdowns or toasts.",
  )).toBeInTheDocument();
});

it("applies choices on click, keeps state across child routes and scopes drawn looks to content", () => {
  const { container, rerender } = render(<MobileDemoShell><div>First child</div></MobileDemoShell>);
  const toggle = openBar();
  expect(toggle).toHaveTextContent(/\b0\b/);
  const radius = option("C1", "radius-20");
  fireEvent.focus(radius);
  expect(radius).toHaveAttribute("aria-pressed", "false");
  expect(root.style.getPropertyValue("--choice-card-radius")).toBe("");
  fireEvent.click(radius);
  expect(toggle).toHaveTextContent(/\b1\b/);

  const candidate = MOBILE_CHOICE_ROWS.find(({ id }) => id === "C1")!.facets[0].candidates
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

  rerender(<MobileDemoShell><div>Second child</div></MobileDemoShell>);
  expect(scope).toHaveTextContent("Second child");
  expect(radius).toHaveAttribute("aria-pressed", "true");
  expect(scope).toHaveAttribute("data-choice-card-surface", "fill");
  expect(root.style.getPropertyValue("--choice-card-radius")).toBe("20px");
});

it("removes only shell changes on reset and unmount, and starts at today on remount", () => {
  const initial = rootState();
  const { container, unmount } = render(<MobileDemoShell><div>Child route</div></MobileDemoShell>);
  const toggle = openBar();
  fireEvent.click(option("C1", "radius-28"));
  fireEvent.click(option("C2", "fill"));
  fireEvent.click(option("C6", "size-16"));
  fireEvent.click(option("C13", "card-12"));
  expect(root.style.getPropertyValue("--choice-select-trigger-text-size")).toBe("16px");
  expect(setToasterLook).toHaveBeenLastCalledWith("card");
  fireEvent.click(option("C6", "today"));
  expect(root.style.getPropertyValue("--choice-select-trigger-text-size")).toBe("");

  fireEvent.click(container.querySelector<HTMLElement>("[data-demo-reset]")!);
  expect(container.querySelector("[data-demo-scope]")).not.toHaveAttribute("data-choice-card-surface");
  expect(toggle).toHaveTextContent(/\b0\b/);
  expect(rootState()).toEqual(initial);
  expect(root).toHaveAttribute("data-seeded", "original");
  expect(setToasterLook).toHaveBeenLastCalledWith(null);

  fireEvent.click(option("C6", "size-16"));
  fireEvent.click(option("C13", "card-12"));
  unmount();
  expect(rootState()).toEqual(initial);
  expect(root).toHaveAttribute("data-seeded", "original");
  expect(setToasterLook).toHaveBeenLastCalledWith(null);

  const remount = render(<MobileDemoShell><div>New visit</div></MobileDemoShell>);
  openBar();
  for (const button of remount.container.querySelectorAll('[data-demo-choice-option="today"]')) {
    expect(button).toHaveAttribute("aria-pressed", "true");
  }
});
