import { fireEvent, render, within } from "@testing-library/react";
import { setToasterLook } from "@/components/ui/toaster-look";
import { CHOICE_SETTINGS } from "../../choice-settings";
import { DESKTOP_CHOICE_ROWS } from "../choice-candidates";
import { PageChoiceSwitcher } from "../PageChoiceSwitcher";

jest.mock("@/components/ui/toaster-look", () => ({ setToasterLook: jest.fn() }));

const root = document.documentElement;
const rows = DESKTOP_CHOICE_ROWS.filter(({ scope }) => scope === "page");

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

it("replaces field settings with a touch attribute and leaves the other rows active", () => {
  const { container } = render(<PageChoiceSwitcher rows={rows} />);
  fireEvent.click(option(container, "C12", "radius-24"));
  fireEvent.click(option(container, "C6", "size-13-medium"));
  const sizes = CHOICE_SETTINGS.filter(({ row, name }) => row === "C6" && name.endsWith("-text-size"));
  for (const { name } of sizes) expect(root.style.getPropertyValue(name)).toBe("13px");
  expect(root).toHaveAttribute("data-choice-field-weight", "500");
  fireEvent.click(option(container, "C6", "touch-16"));
  for (const { name } of sizes) expect(root.style.getPropertyValue(name)).toBe("");
  expect(root).not.toHaveAttribute("data-choice-field-weight");
  expect(root).toHaveAttribute("data-choice-touch-text", "16");
  expect(root.style.getPropertyValue("--choice-modal-radius")).toBe("24px");
});

it("restores the root after selecting today and after unmount while preserving unrelated values", () => {
  const initialStyle = root.getAttribute("style");
  const initialAttributes = root.getAttributeNames().sort();
  const { container, unmount } = render(<PageChoiceSwitcher rows={rows} />);
  fireEvent.click(option(container, "C5", "fields-12-dropdowns-16-rows-12"));
  fireEvent.click(option(container, "C6", "size-13-medium"));
  fireEvent.click(option(container, "C12", "radius-24"));
  fireEvent.click(option(container, "C13", "bar"));
  expect(setToasterLook).toHaveBeenLastCalledWith("bar");
  for (const { id } of rows) fireEvent.click(option(container, id, "today"));
  expect(setToasterLook).toHaveBeenLastCalledWith(null);
  expect(root.getAttribute("style")).toBe(initialStyle);
  expect(root.getAttributeNames().sort()).toEqual(initialAttributes);
  expect(root).toHaveAttribute("data-seeded", "original");

  fireEvent.click(option(container, "C5", "fields-12-dropdowns-22-rows-16"));
  fireEvent.click(option(container, "C6", "touch-16"));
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
