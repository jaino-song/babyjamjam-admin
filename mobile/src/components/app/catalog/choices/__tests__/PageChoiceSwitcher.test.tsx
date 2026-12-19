import { fireEvent, render, within } from "@testing-library/react";
import { setToasterLook } from "@/components/ui/toaster-look";
import { CHOICE_SETTINGS } from "../../choice-settings";
import { MOBILE_CHOICE_ROWS } from "../choice-candidates";
import { PageChoiceSwitcher } from "../PageChoiceSwitcher";

jest.mock("@/components/ui/toaster-look", () => ({ setToasterLook: jest.fn() }));

const root = document.documentElement;
const rows = MOBILE_CHOICE_ROWS.filter(({ scope }) => scope === "page");

function option(container: HTMLElement, row: string, id: string) {
  const group = container.querySelector<HTMLElement>(`[data-page-choice-row="${row}"]`)!;
  return within(group).getAllByRole("button")
    .find((button) => button.getAttribute("data-page-choice-option") === id)!;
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

it("marks every option and selects on click only", () => {
  const { container } = render(<PageChoiceSwitcher rows={rows} />);
  for (const row of rows) {
    const group = within(container).getByRole("group", { name: row.title });
    expect(group).toHaveAttribute("data-page-choice-row", row.id);
    const ids = ["today", ...row.facets.flatMap(({ candidates }) => candidates.slice(1).map(({ id }) => id))];
    expect(within(group).getAllByRole("button").map((button) => button.getAttribute("data-page-choice-option"))).toEqual(ids);
    expect(option(container, row.id, "today")).toHaveAttribute("aria-pressed", "true");
  }
  const radius = option(container, "C12", "radius-24");
  fireEvent.focus(radius);
  expect(radius).toHaveAttribute("aria-pressed", "false");
  expect(root.style.getPropertyValue("--choice-modal-radius")).toBe("");
  fireEvent.click(radius);
  expect(radius).toHaveAttribute("aria-pressed", "true");
  expect(root.style.getPropertyValue("--choice-modal-radius")).toBe("24px");
  expect(setToasterLook).not.toHaveBeenCalled();
});

it("resets select text sizes independently and leaves the other rows active", () => {
  const { container } = render(<PageChoiceSwitcher rows={rows} />);
  fireEvent.click(option(container, "C12", "radius-24"));
  fireEvent.click(option(container, "C6", "size-16"));
  const sizes = CHOICE_SETTINGS.filter(({ row, name }) => row === "C6" && name.endsWith("-text-size"));
  for (const { name } of sizes) expect(root.style.getPropertyValue(name)).toBe("16px");
  expect(sizes.map(({ name }) => name)).toEqual([
    "--choice-select-trigger-text-size",
    "--choice-select-item-text-size",
  ]);
  fireEvent.click(option(container, "C6", "today"));
  for (const { name } of sizes) expect(root.style.getPropertyValue(name)).toBe("");
  expect(root.style.getPropertyValue("--choice-modal-radius")).toBe("24px");
});

it("replaces the 12px card radius with 16px while keeping the card look", () => {
  const { container } = render(<PageChoiceSwitcher rows={rows} />);
  fireEvent.click(option(container, "C13", "card-12"));
  expect(root.style.getPropertyValue("--choice-toast-card-radius")).toBe("12px");
  expect(setToasterLook).toHaveBeenLastCalledWith("card");
  fireEvent.click(option(container, "C13", "card-16"));
  expect(root.style.getPropertyValue("--choice-toast-card-radius")).toBe("16px");
  expect(root.getAttribute("style")).not.toContain("12px");
  expect(setToasterLook).toHaveBeenLastCalledWith("card");
});

it("restores the root after selecting today and after unmount while preserving unrelated values", () => {
  const initialStyle = root.getAttribute("style");
  const initialAttributes = root.getAttributeNames().sort();
  const { container, unmount } = render(<PageChoiceSwitcher rows={rows} />);
  fireEvent.click(option(container, "C5", "fields-12-dropdowns-16-rows-12"));
  fireEvent.click(option(container, "C6", "size-16"));
  fireEvent.click(option(container, "C12", "radius-24"));
  fireEvent.click(option(container, "C13", "card-12"));
  expect(setToasterLook).toHaveBeenLastCalledWith("card");
  for (const { id } of rows) fireEvent.click(option(container, id, "today"));
  expect(setToasterLook).toHaveBeenLastCalledWith(null);
  expect(root.getAttribute("style")).toBe(initialStyle);
  expect(root.getAttributeNames().sort()).toEqual(initialAttributes);
  expect(root).toHaveAttribute("data-seeded", "original");

  fireEvent.click(option(container, "C5", "fields-12-dropdowns-22-rows-16"));
  fireEvent.click(option(container, "C6", "size-16"));
  fireEvent.click(option(container, "C12", "radius-24"));
  fireEvent.click(option(container, "C13", "card-12"));
  expect(setToasterLook).toHaveBeenLastCalledWith("card");
  unmount();
  expect(setToasterLook).toHaveBeenLastCalledWith(null);
  expect(root.getAttribute("style")).toBe(initialStyle);
  expect(root.getAttributeNames().sort()).toEqual(initialAttributes);
  expect(root).toHaveAttribute("data-seeded", "original");

  const remount = render(<PageChoiceSwitcher rows={rows} />);
  for (const { id } of rows) expect(option(remount.container, id, "today")).toHaveAttribute("aria-pressed", "true");
});

it("clears select focus corners independently of modal focus corners and clears both on unmount", () => {
  const { container, unmount } = render(<PageChoiceSwitcher rows={rows} />);
  const selectAttribute = "data-choice-keep-select-corners";
  const modalAttribute = "data-choice-keep-modal-corners";
  expect(root).not.toHaveAttribute(selectAttribute);
  expect(root).not.toHaveAttribute(modalAttribute);

  fireEvent.click(option(container, "C5", "fields-12-dropdowns-16-rows-12"));
  expect(root).toHaveAttribute(selectAttribute, "true");
  fireEvent.click(option(container, "C12", "radius-24"));
  expect(root).toHaveAttribute(modalAttribute, "true");
  fireEvent.click(option(container, "C5", "today"));
  expect(root).not.toHaveAttribute(selectAttribute);
  expect(root).toHaveAttribute(modalAttribute, "true");
  const modal = rows.find(({ id }) => id === "C12")!.facets[0].candidates[1];
  for (const [name, value] of Object.entries(modal.values)) {
    expect(root.style.getPropertyValue(name)).toBe(value);
  }

  fireEvent.click(option(container, "C5", "fields-12-dropdowns-22-rows-16"));
  expect(root).toHaveAttribute(selectAttribute, "true");
  unmount();
  expect(root).not.toHaveAttribute(selectAttribute);
  expect(root).not.toHaveAttribute(modalAttribute);
  for (const name of Object.keys(modal.values)) expect(root.style.getPropertyValue(name)).toBe("");
});
