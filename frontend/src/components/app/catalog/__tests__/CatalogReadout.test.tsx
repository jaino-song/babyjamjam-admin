import { fireEvent, render, screen } from "@testing-library/react";
import { useGlintUiScaleValue } from "@/components/app/v3/useGlintUiScale";
import { CatalogReadout } from "../CatalogReadout";

jest.mock("@/components/app/v3/useGlintUiScale", () => ({
  useGlintUiScaleValue: jest.fn(),
}));

const publishedScale = jest.mocked(useGlintUiScaleValue);
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
let scale: string;
let textScale: string;
let coarse: boolean;

beforeEach(() => {
  scale = "0.8";
  textScale = "0.875";
  coarse = false;
  publishedScale.mockReturnValue(0.8);
  jest.replaceProperty(window, "innerWidth", 1280);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: jest.fn((query: string) => ({ matches: query === "(pointer: coarse)" && coarse })),
  });

  const originalPropertyValue = CSSStyleDeclaration.prototype.getPropertyValue;
  jest.spyOn(CSSStyleDeclaration.prototype, "getPropertyValue").mockImplementation(function (
    this: CSSStyleDeclaration,
    property: string,
  ) {
    if (property.endsWith("-text-scale")) return textScale;
    if (property.endsWith("-ui-scale")) return scale;
    return originalPropertyValue.call(this, property);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
});

it("shows the viewport, both live scales and the primary pointer", () => {
  render(<CatalogReadout />);

  for (const value of ["1280", "0.8", "0.875", "fine"]) {
    expect(screen.getByText(value)).toBeInTheDocument();
  }
});

it("resolves a text scale expression from the probe's computed width", () => {
  textScale = "max(0.8, .875)";
  const originalComputedStyle = window.getComputedStyle.bind(window);
  const probeWidth = jest.spyOn(CSSStyleDeclaration.prototype, "width", "set");
  jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
    if (element instanceof HTMLElement && element.style.visibility === "hidden") {
      return Object.assign(document.createElement("div").style, { width: "875px" });
    }
    return originalComputedStyle(element);
  });

  render(<CatalogReadout />);

  expect(screen.getByText("0.875")).toBeInTheDocument();
  expect(probeWidth).toHaveBeenCalledWith(expect.stringContaining("-text-scale"));
});

it("updates viewport and pointer on resize and then follows the published scales", () => {
  const { rerender } = render(<CatalogReadout />);
  jest.replaceProperty(window, "innerWidth", 1600);
  coarse = true;
  fireEvent(window, new Event("resize"));

  for (const value of ["1600", "0.8", "0.875", "coarse"]) {
    expect(screen.getByText(value)).toBeInTheDocument();
  }

  scale = "0.99";
  textScale = "0.99";
  publishedScale.mockReturnValue(0.99);
  rerender(<CatalogReadout />);

  expect(screen.getAllByText("0.99")).toHaveLength(2);
  expect(screen.queryByText("0.875")).not.toBeInTheDocument();
});
