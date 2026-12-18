import { fireEvent, render, screen } from "@testing-library/react";
import { CatalogReadout } from "../CatalogReadout";

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
let coarse: boolean;

beforeEach(() => {
  coarse = true;
  jest.replaceProperty(window, "innerWidth", 390);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: jest.fn((query: string) => ({ matches: query === "(pointer: coarse)" && coarse })),
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
});

it("shows the viewport width, primary pointer and no scale", () => {
  render(<CatalogReadout />);

  for (const value of ["390", "coarse", "no scale"]) {
    expect(screen.getByText(value)).toBeInTheDocument();
  }
  expect(window.matchMedia).toHaveBeenCalledWith("(pointer: coarse)");
});

it("updates the width and pointer on resize", () => {
  render(<CatalogReadout />);
  coarse = false;
  jest.replaceProperty(window, "innerWidth", 430);
  fireEvent(window, new Event("resize"));

  expect(screen.getByText("430")).toBeInTheDocument();
  expect(screen.getByText("fine")).toBeInTheDocument();
  expect(screen.queryByText("390")).not.toBeInTheDocument();
  expect(screen.queryByText("coarse")).not.toBeInTheDocument();
});
