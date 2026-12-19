import { render, screen } from "@testing-library/react";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import DetailPage from "./detail/page";
import FeedbackPage from "./feedback/page";
import FormPage from "./form/page";
import Layout from "./layout";
import ListPage from "./list/page";
import IndexPage from "./page";

jest.mock("next/navigation", () => ({
  notFound: jest.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
  redirect: jest.fn(() => { throw new Error("NEXT_REDIRECT"); }),
}));
jest.mock("@/components/app/catalog/demo/DemoListScreen", () => ({ DemoListScreen: () => <div>List screen</div> }));
jest.mock("@/components/app/catalog/demo/DemoDetailScreen", () => ({ DemoDetailScreen: () => <div>Detail screen</div> }));
jest.mock("@/components/app/catalog/demo/DemoFormScreen", () => ({ DemoFormScreen: () => <div>Form screen</div> }));
jest.mock("@/components/app/catalog/demo/DemoFeedbackScreen", () => ({ DemoFeedbackScreen: () => <div>Feedback screen</div> }));
jest.mock("@/components/app/catalog/demo/DesktopDemoShell", () => ({
  DesktopDemoShell: ({ children }: { children: ReactNode }) => <section aria-label="Demo shell">{children}</section>,
}));

const pages = [
  ["List screen", ListPage],
  ["Detail screen", DetailPage],
  ["Form screen", FormPage],
  ["Feedback screen", FeedbackPage],
] as const;

function setEnvironment(NODE_ENV: NodeJS.ProcessEnv["NODE_ENV"]) {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV });
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe.each(["production", "test"] as const)("in %s", (environment) => {
  it.each([...pages, ["index", IndexPage], ["layout", () => Layout({ children: null })]] as const)(
    "%s returns 404",
    (_, route) => {
      setEnvironment(environment);

      expect(() => route()).toThrow("NEXT_NOT_FOUND");
      expect(notFound).toHaveBeenCalledTimes(1);
      expect(redirect).not.toHaveBeenCalled();
    },
  );
});

it.each(pages)("renders %s in development", (name, page) => {
  setEnvironment("development");
  render(page());
  expect(screen.getByText(name)).toBeInTheDocument();
  expect(notFound).not.toHaveBeenCalled();
});

it("redirects the index to the list in development", () => {
  setEnvironment("development");
  expect(IndexPage).toThrow("NEXT_REDIRECT");
  expect(redirect).toHaveBeenCalledWith("/catalog/demo/list");
  expect(notFound).not.toHaveBeenCalled();
});

it("renders the shell around the child in development", () => {
  setEnvironment("development");
  render(Layout({ children: <div>Child route</div> }));
  expect(screen.getByRole("region", { name: "Demo shell" })).toHaveTextContent("Child route");
  expect(notFound).not.toHaveBeenCalled();
});
