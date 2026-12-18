import { render, screen } from "@testing-library/react";
import { notFound } from "next/navigation";
import CatalogPage from "./page";

jest.mock("next/navigation", () => ({
  notFound: jest.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

jest.mock("@/components/app/catalog/DesktopCatalog", () => ({
  DesktopCatalog: () => <div>컴포넌트 카탈로그</div>,
}));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

function setEnvironment(environment: NodeJS.ProcessEnv["NODE_ENV"]) {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: environment });
}

it.each(["production", "test"] as const)("returns 404 in %s", (environment) => {
  setEnvironment(environment);

  expect(() => CatalogPage()).toThrow("NEXT_NOT_FOUND");
  expect(notFound).toHaveBeenCalledTimes(1);
});

it("renders the desktop catalog in development", () => {
  setEnvironment("development");

  render(CatalogPage());

  expect(screen.getByText("컴포넌트 카탈로그")).toBeInTheDocument();
  expect(notFound).not.toHaveBeenCalled();
});
