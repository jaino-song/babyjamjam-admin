import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { renderToString } from "react-dom/server.node";

import { useClientDirectory, useClientListSummary } from "./use-clients";

type BranchState = {
  isInitialLoading: boolean;
  isBranchContextUnavailable: boolean;
  isBranchContextReady: boolean;
};

function BranchStateText({ isInitialLoading, isBranchContextUnavailable, isBranchContextReady }: BranchState) {
  return <>{`loading=${isInitialLoading} unavailable=${isBranchContextUnavailable} ready=${isBranchContextReady}`}</>;
}

function DirectoryProbe() {
  const state = useClientDirectory();
  return <BranchStateText {...state} />;
}

function SummaryProbe() {
  const state = useClientListSummary();
  return <BranchStateText {...state} />;
}

function renderBeforeHydration(probe: ReactElement): string {
  const queryClient = new QueryClient();
  try {
    return renderToString(<QueryClientProvider client={queryClient}>{probe}</QueryClientProvider>);
  } finally {
    queryClient.clear();
  }
}

beforeEach(() => {
  document.cookie = "selected_branch_id=branch-a; path=/";
});

afterEach(() => {
  document.cookie = "selected_branch_id=; Max-Age=0; path=/";
});

it("the directory is loading, not unavailable, before hydration", () => {
  const markup = renderBeforeHydration(<DirectoryProbe />);
  expect(markup).toBe("loading=true unavailable=false ready=false");
});

it("the summary is loading, not unavailable, before hydration", () => {
  const markup = renderBeforeHydration(<SummaryProbe />);
  expect(markup).toBe("loading=true unavailable=false ready=false");
});
